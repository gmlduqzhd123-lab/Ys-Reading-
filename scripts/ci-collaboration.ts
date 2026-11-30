import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
if (process.env.GITHUB_ACTIONS !== "true" || process.env.BOOKFOREST_E2E !== "1")
  throw Error("ISOLATED_CI_ONLY");
const f = JSON.parse(fs.readFileSync("e2e/.runtime/fixtures.json", "utf8"));
if (!/^http:\/\/(127\.0\.0\.1|localhost):54321$/.test(f.url))
  throw Error("LOCAL_TEST_PROJECT_REQUIRED");
const cfg = JSON.parse(
  execFileSync("npx", ["--no-install", "supabase", "status", "-o", "json"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }),
);
const admin = createClient(f.url, cfg.SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const owner = createClient(f.url, f.key, {
  auth: { persistSession: false, autoRefreshToken: false },
});
function checked<T extends { data: unknown; error: unknown }>(
  r: T,
  code: string,
): NonNullable<T["data"]> {
  if (r.error || r.data === null || r.data === undefined) throw Error(code);
  return r.data as NonNullable<T["data"]>;
}
checked(
  await owner.auth.signInWithPassword({
    email: f.accounts[1].email,
    password: f.accounts[1].password,
  }),
  "CI_STAFF_OWNER_LOGIN",
);
const accounts: {
  id: string;
  email: string;
  password: string;
  kind: string;
}[] = [];
for (const kind of ["review", "students"]) {
  const email = "ci.delegate." + randomUUID() + "@example.com",
    password = "Delegate-CI-" + randomUUID() + "aA!";
  const data = checked(
    await admin.auth.admin.createUser({ email, password, email_confirm: true }),
    "CI_STAFF_CREATE",
  );
  if (!data.user) throw Error("CI_STAFF_CREATE");
  accounts.push({ id: data.user.id, email, password, kind });
}
execFileSync(
  "docker",
  [
    "exec",
    "-i",
    "supabase_db_bookforest",
    "psql",
    "-U",
    "postgres",
    "-d",
    "postgres",
    "-v",
    "ON_ERROR_STOP=1",
    "-q",
  ],
  {
    input:
      "update public.profiles set role='teacher',consent_status='verified' where id in (" +
      accounts.map((x) => "'" + x.id + "'").join(",") +
      ");",
    stdio: ["pipe", "pipe", "pipe"],
  },
);
async function command(client: typeof owner, name: string, payload: unknown) {
  return checked(
    await client.rpc("collaboration_command", {
      p_command: name,
      p_payload: payload,
      p_request_id: randomUUID(),
    }),
    "CI_STAFF_COMMAND",
  );
}
const clients = [];
for (const account of accounts) {
  const inv = await command(owner, "invite", {
    kind: "classroom",
    classroom: f.classroom,
    target: account.id,
    permissions: [account.kind],
  });
  const client = createClient(f.url, f.key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  checked(
    await client.auth.signInWithPassword({
      email: account.email,
      password: account.password,
    }),
    "CI_STAFF_LOGIN",
  );
  await command(client, "accept", { code: inv.code });
  clients.push(client);
}
const [reviewer, studentAdmin] = clients;
const submitted = checked(
  await reviewer
    .from("submissions")
    .select("id,student_id")
    .eq("status", "submitted")
    .limit(1),
  "CI_STAFF_READ",
);
if (submitted.length !== 1) throw Error("CI_STAFF_REVIEW_TARGET");
const reviewArgs = {
  p_submission_id: submitted[0].id,
  p_body: "합성 작품의 근거와 표현을 확인했습니다.",
  p_decision: "completed",
};
checked(await reviewer.rpc("review_work", reviewArgs), "CI_STAFF_REVIEW");
checked(await reviewer.rpc("review_work", reviewArgs), "CI_STAFF_REVIEW_RETRY");
const events = checked(
  await admin
    .from("activity_events")
    .select("id")
    .eq("student_id", submitted[0].student_id)
    .eq("kind", "mission"),
  "CI_STAFF_REWARD",
);
if (events.length !== 1) throw Error("CI_STAFF_DUPLICATE_REWARD");

// Use a fresh student so reward and version counts are independent of browser fixtures.
const raceEmail = "ci.review-race." + randomUUID() + "@example.com";
const racePassword = "ReviewRace-CI-" + randomUUID() + "aA!";
const raceAccount = checked(await admin.auth.admin.createUser({
  email: raceEmail, password: racePassword, email_confirm: true,
}), "CI_REVIEW_RACE_ACCOUNT").user;
if (!raceAccount) throw Error("CI_REVIEW_RACE_ACCOUNT");
checked(await admin.from("profiles").update({ consent_status: "verified" }).eq("id", raceAccount.id)
  .select("id").single(), "CI_REVIEW_RACE_CONSENT");
checked(await admin.from("enrollments").insert({ classroom_id: f.classroom, student_id: raceAccount.id })
  .select("student_id").single(), "CI_REVIEW_RACE_ENROLLMENT");
const raceStudent = createClient(f.url, f.key, { auth: { persistSession: false, autoRefreshToken: false } });
checked(await raceStudent.auth.signInWithPassword({ email: raceEmail, password: racePassword }), "CI_REVIEW_RACE_LOGIN");
const submitArgs = {
  p_assignment_id: f.assignment, p_title: "CI 동시 검토", p_body: "두 교사의 검토를 확인하는 합성 글입니다.",
  p_request_id: randomUUID(),
};
const original = checked(await raceStudent.rpc("submit_work", submitArgs), "CI_REVIEW_RACE_FIRST");
function reviewArgsFor(id: string, body: string, decision: "completed" | "revision_requested" = "completed") {
  return {
    p_command: "review_batch", p_request_id: randomUUID(),
    p_payload: { items: [{ id, kind: "writing", read: true }], body, decision },
  };
}
const revision = reviewArgsFor(original.id, "수정할 부분을 더 자세히 설명해 보세요.", "revision_requested");
checked(await owner.rpc("participation_command", revision), "CI_REVIEW_RACE_REQUEST_REVISION");
const revisedArgs = { ...submitArgs, p_body: "피드백을 확인하고 근거를 추가한 다음 버전입니다.", p_request_id: randomUUID() };
const staleRequests = [
  reviewArgsFor(original.id, "이전 버전을 확인했습니다."),
  reviewArgsFor(original.id, "다른 교사가 이전 버전을 확인했습니다."),
];
const [firstStale, secondStale, revised, retry] = await Promise.all([
  owner.rpc("participation_command", staleRequests[0]),
  reviewer.rpc("participation_command", staleRequests[1]),
  raceStudent.rpc("submit_work", revisedArgs),
  raceStudent.rpc("submit_work", revisedArgs),
]);
for (const result of [firstStale, secondStale]) {
  if (!["BF_STALE_SUBMISSION", "BF_ALREADY_REVIEWED"].includes(result.error?.message ?? ""))
    throw Error("CI_REVIEW_RACE_STALE_DECISION");
}
const savedVersion = checked(revised, "CI_REVIEW_RACE_REVISED");
if (savedVersion.version !== 2 || savedVersion.status !== "submitted" ||
  checked(retry, "CI_REVIEW_RACE_RETRY").id !== savedVersion.id) throw Error("CI_REVIEW_RACE_DUPLICATE_VERSION");

const contenders = [
  { client: owner, peer: reviewer, id: f.accounts[1].id, args: reviewArgsFor(savedVersion.id, "근거를 보강했어요.") },
  { client: reviewer, peer: owner, id: accounts[0].id, args: reviewArgsFor(savedVersion.id, "표현을 명확하게 다듬었어요.") },
];
const results = await Promise.all(contenders.map(item => item.client.rpc("participation_command", item.args)));
const accepted = results.flatMap((outcome, index) => {
  if (!outcome.error && outcome.data?.reviewed === 1) return [contenders[index]];
  if (outcome.error?.message !== "BF_ALREADY_REVIEWED") throw Error("CI_REVIEW_RACE_CONFLICT");
  return [];
});
if (accepted.length !== 1) throw Error("CI_REVIEW_RACE_DOUBLE_DECISION");
const winner = accepted[0];
checked(await winner.client.rpc("participation_command", winner.args), "CI_REVIEW_RACE_TEACHER_RETRY");
const receiptArgs = { p_request_id: winner.args.p_request_id };
const [ownReceipt, otherReceipt, rejectedReceipt, versions, comments, awards] = await Promise.all([
  winner.client.rpc("teacher_review_receipt", receiptArgs),
  winner.peer.rpc("teacher_review_receipt", receiptArgs),
  owner.rpc("teacher_review_receipt", { p_request_id: staleRequests[0].p_request_id }),
  admin.from("submissions").select("id,version,status").eq("student_id", raceAccount.id).eq("assignment_id", f.assignment).order("version"),
  admin.from("feedback").select("submission_id,teacher_id,decision").in("submission_id", [original.id, savedVersion.id]),
  admin.from("activity_events").select("kind,id,coins").eq("student_id", raceAccount.id).eq("source_key", f.assignment),
]);
if (checked(ownReceipt, "CI_REVIEW_RACE_RECEIPT").reviewed !== 1 || otherReceipt.error || otherReceipt.data !== null ||
  rejectedReceipt.error || rejectedReceipt.data !== null) throw Error("CI_REVIEW_RACE_RECEIPT_SCOPE");
const persisted = checked(versions, "CI_REVIEW_RACE_VERSIONS"),
  feedback = checked(comments, "CI_REVIEW_RACE_FEEDBACK"),
  rewards = checked(awards, "CI_REVIEW_RACE_REWARD");
if (persisted.length !== 2 || persisted[0].id !== original.id || persisted[0].status !== "revision_requested" ||
  persisted[1].id !== savedVersion.id || persisted[1].status !== "completed" ||
  feedback.length !== 2 || !feedback.some(row => row.submission_id === original.id && row.decision === "revision_requested") ||
  !feedback.some(row => row.submission_id === savedVersion.id && row.teacher_id === winner.id && row.decision === "completed") ||
  rewards.length !== 2 || rewards.filter(row => row.kind === "mission").length !== 1 ||
  rewards.filter(row => row.kind === "revision").length !== 1) throw Error("CI_REVIEW_RACE_PERSISTENCE");
const ledger = checked(await admin.from("economy_ledger").select("source_key,amount").eq("student_id", raceAccount.id),
  "CI_REVIEW_RACE_LEDGER");
const paid = rewards.filter(row => row.coins > 0);
if (ledger.length !== paid.length || paid.some(event => !ledger.some(row =>
  row.source_key === "event:" + event.id && row.amount === event.coins))) throw Error("CI_REVIEW_RACE_LEDGER_DUPLICATE");
console.log(JSON.stringify({ concurrentReviewers: 2, concurrentStudentWrites: 2,
  acceptedLatestReviews: 1, persistedVersions: 2, feedbackPerVersion: 1, duplicateRewards: 0, scopedReviewReceipts: true }));

const reportStudents = checked(
  await reviewer
    .from("enrollments")
    .select("student_id")
    .eq("classroom_id", f.classroom)
    .neq("student_id", f.student.id)
    .order("student_id")
    .limit(5),
  "CI_STAFF_REPORT_STUDENTS",
);
const previews = [];
for (const s of reportStudents) {
  const state = checked(
    await reviewer.rpc("growth_report_state", {
      p_classroom: f.classroom,
      p_student: s.student_id,
      p_page: 1,
    }),
    "CI_STAFF_REPORT_PREVIEW",
  );
  previews.push({
    student: s.student_id,
    title: "CI 함께 검토할 초안",
    note: "",
    token: state.sourceToken,
    version: state.latestVersion,
  });
}
const last = previews.at(-1)!;
const [batch, single] = await Promise.all([
  reviewer.rpc("batch_report_drafts", {
    p_classroom: f.classroom,
    p_from: null,
    p_until: null,
    p_items: previews,
    p_request_id: randomUUID(),
  }),
  owner.rpc("create_reviewed_report", {
    p_classroom: f.classroom,
    p_student: last.student,
    p_from: null,
    p_until: null,
    p_works: [],
    p_title: "CI 동시 개별 초안",
    p_note: "",
    p_expected_version: last.version,
    p_source_token: last.token,
    p_request_id: randomUUID(),
  }),
]);
checked(batch, "CI_STAFF_REPORT_BATCH");
if (single.error && !single.error.message.includes("BF_REPORT_CONFLICT"))
  throw Error("CI_STAFF_REPORT_CONCURRENT");
const reports = checked(
  await admin
    .from("term_reports")
    .select("student_id,version,published_at")
    .in(
      "student_id",
      previews.map((x) => x.student),
    ),
  "CI_STAFF_REPORT_PERSISTENCE",
);
if (
  reports.length !== 5 ||
  reports.some((x) => x.version !== 1 || x.published_at !== null)
)
  throw Error("CI_STAFF_REPORT_DUPLICATE");
const hidden = checked(
  await studentAdmin.from("reading_logs").select("id"),
  "CI_STAFF_ADMIN_READ",
);
if (hidden.length) throw Error("CI_STAFF_ADMIN_BODY_EXPOSED");
const hiddenWriting = checked(
  await studentAdmin.from("submissions").select("id"),
  "CI_STAFF_ADMIN_WRITING",
);
if (hiddenWriting.length) throw Error("CI_STAFF_ADMIN_WRITING_EXPOSED");
async function edge(input: unknown) {
  const session = (await studentAdmin.auth.getSession()).data.session!;
  const r = await fetch(f.url + "/functions/v1/account-operations", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + session.access_token,
      apikey: f.key,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(input),
  });
  return { status: r.status, data: await r.json() };
}
const loginId = "delegate" + randomUUID().replaceAll("-", "").slice(0, 16),
  password = "Issued-CI-" + randomUUID() + "aA!";
const input = {
  kind: "create_students",
  classroomId: f.classroom,
  students: [{ loginId, name: "CI 위임 발급", password }],
  requestId: randomUUID(),
};
const issued = await edge(input);
if (!issued.data.ok) throw Error("CI_STAFF_EDGE_ISSUANCE");
const rows = checked(
  await admin.from("profiles").select("id").eq("display_name", "CI 위임 발급"),
  "CI_STAFF_ISSUED_PROFILE",
);
if (rows.length !== 1) throw Error("CI_STAFF_ISSUED_PROFILE");
const student = createClient(f.url, f.key, {
  auth: { persistSession: false, autoRefreshToken: false },
});
checked(
  await student.auth.signInWithPassword({
    email: loginId + "@students.bookforest.invalid",
    password,
  }),
  "CI_STAFF_ISSUED_LOGIN",
);
const newPassword = "Reset-CI-" + randomUUID() + "aA!";
const reset = await edge({
  kind: "reset_password",
  classroomId: f.classroom,
  studentId: rows[0].id,
  password: newPassword,
  requestId: randomUUID(),
});
if (!reset.data.ok) throw Error("CI_STAFF_PASSWORD_RESET");
const oldLogin = await student.auth.signInWithPassword({
  email: loginId + "@students.bookforest.invalid",
  password,
});
if (!oldLogin.error) throw Error("CI_STAFF_OLD_PASSWORD_ACCEPTED");
checked(
  await student.auth.signInWithPassword({
    email: loginId + "@students.bookforest.invalid",
    password: newPassword,
  }),
  "CI_STAFF_RESET_LOGIN",
);
const foreign = checked(
  await owner.rpc("create_classroom", { p_name: "CI 다른 위임 범위" }),
  "CI_STAFF_FOREIGN_CLASS",
);
const denied = await edge({
  ...input,
  classroomId: foreign.id,
  requestId: randomUUID(),
  students: [
    {
      loginId: "wrong" + randomUUID().replaceAll("-", "").slice(0, 16),
      name: "CI 거부",
      password,
    },
  ],
});
if (denied.data.ok) throw Error("CI_STAFF_CROSS_CLASS");
const state = checked(
  await owner.rpc("collaboration_state", {
    p_classroom: f.classroom,
    p_page: 1,
  }),
  "CI_STAFF_CURRENT",
);
const membership = state.staff.find(
  (x: { id: string }) => x.id === accounts[1].id,
);
await command(owner, "revoke_staff", {
  classroom: f.classroom,
  target: accounts[1].id,
  revision: membership.revision,
});
const revoked = await edge({
  ...input,
  requestId: randomUUID(),
  students: [
    {
      loginId: "revoked" + randomUUID().replaceAll("-", "").slice(0, 16),
      name: "CI 회수",
      password,
    },
  ],
});
if (revoked.data.ok) throw Error("CI_STAFF_REVOKED_WRITE");
console.log(
  JSON.stringify({
    environment: "isolated-github-runner",
    delegatedWritingReview: true,
    oneRewardForRetry: true,
    scopedStudentIssuance: true,
    issuedAccountLogin: true,
    studentAdminCannotReadWriting: true,
    crossClassDenied: true,
    revocationDenied: true,
    concurrentPrivateReports: true,
    delegatedPasswordReset: true,
  }),
);
