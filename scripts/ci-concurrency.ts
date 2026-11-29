import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { createPoolRetryFetch } from "../src/lib/supabase/pool-retry";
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
let poolWaitRetries = 0;
const requestFetch = createPoolRetryFetch(undefined, () => poolWaitRetries++);
const admin = createClient(f.url, cfg.SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
  global: { fetch: requestFetch },
});
const userClient = () => createClient(f.url, f.key, {
  auth: { persistSession: false, autoRefreshToken: false },
  global: { fetch: requestFetch },
});
const classroomIds = [f.classroom, randomUUID(), randomUUID()],
  assignmentIds = [f.assignment, randomUUID(), randomUUID()];
const users: { id: string; email: string; password: string }[] = [];
const studentCount = 90;
for (let i = 0; i < studentCount; i++) {
  const email = "ci.load." + randomUUID() + "@example.com",
    password = "Load-CI-Only-" + randomUUID() + "aA!";
  const r = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { display_name: "CI 동시사용 " + (i + 1) },
  });
  if (r.error || !r.data.user) throw Error("CI_LOAD_ACCOUNT_CREATE");
  users.push({ id: r.data.user.id, email, password });
}
const sql =
  classroomIds
    .slice(1)
    .map(
      (id, i) =>
        `insert into public.classrooms(id,name,teacher_id) values('${id}','CI 동시 학급 ${i + 2}','${f.accounts[i === 0 ? 1 : 0].id}');insert into public.assignments(id,classroom_id,mission_id,mission_snapshot) select '${assignmentIds[i + 1]}','${id}',mission_id,mission_snapshot from public.assignments where id='${f.assignment}';`,
    )
    .join("") +
  "update public.profiles set consent_status='verified' where id in (" +
  users.map((x) => "'" + x.id + "'").join(",") +
  ");insert into public.enrollments(classroom_id,student_id) values " +
  users
    .map((x, i) => "('" + classroomIds[i % 3] + "','" + x.id + "')")
    .join(",") +
  ";insert into public.reading_logs(classroom_id,student_id,book,read_on,status,thought) select e.classroom_id,e.student_id,'{\"title\":\"CI 과거 도서\"}'::jsonb,'2025-01-01'::date+g*10,'completed','기간별 조회용 합성 기록' from public.enrollments e cross join generate_series(1,30)g where e.student_id in (" +
  users.map((x) => "'" + x.id + "'").join(",") +
  ");";
function fixtureSql(input: string) {
  execFileSync("docker", [
    "exec", "-i", "supabase_db_bookforest", "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-q",
  ], { input, stdio: ["pipe", "pipe", "pipe"], timeout: 60000 });
}
fixtureSql(sql);
const date = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Seoul",
}).format(new Date());
function valid(r: { error: unknown; status?: number }, label: string) {
  if (!r.error) return;
  const error = r.error as { code?: string; message?: string };
  // Only error classifications belong in CI logs, never payloads or record text.
  const code = String(error.code ?? "UNKNOWN")
    .replace(/[^A-Za-z0-9_]/g, "")
    .slice(0, 40);
  const reason = /^BF_[A-Z0-9_]+$/.test(error.message ?? "")
    ? error.message
    : "";
  throw Error([label, code, r.status ?? 0, reason].join(":"));
}
const teachers = await Promise.all([1, 0].map(async (index) => {
  const client = userClient();
  const { email, password } = f.accounts[index];
  valid(await client.auth.signInWithPassword({ email, password }), "CI_LOAD_TEACHER_LOGIN");
  return { client, classroom: classroomIds[index === 1 ? 0 : 2], startsWithSearch: index === 1 };
}));
const historicalAssignmentIds = classroomIds.flatMap(classroom =>
  Array.from({ length: 100 }, (_, index) => ({ id: randomUUID(), classroom, item: index + 1 })),
);
const historyScope = historicalAssignmentIds.map(assignment => "'" + assignment.id + "'").join(",");
const participants = await Promise.all(users.map(async user => {
  const client = userClient(), begin = performance.now();
  valid(await client.auth.signInWithPassword({ email: user.email, password: user.password }), "CI_LOAD_LOGIN");
  return { user, client, loginMs: performance.now() - begin };
}));
// A student used by the existing fixtures supplies the history in the same classes
// as the writing requests. Its extra memberships and history are removed before the restore drill.
fixtureSql(`
begin;
insert into public.enrollments(classroom_id,student_id)
values ('${classroomIds[1]}','${f.mobile.id}'),('${classroomIds[2]}','${f.mobile.id}');
create temp table mixed_history(id uuid, classroom_id uuid, item integer) on commit drop;
insert into mixed_history values ${historicalAssignmentIds.map(a => `('${a.id}','${a.classroom}',${a.item})`).join(",")};
insert into public.assignments(id,classroom_id,mission_id,mission_snapshot)
select h.id,h.classroom_id,a.mission_id,jsonb_build_object('title','CI 동시 조회 이력')
from mixed_history h cross join public.assignments a where a.id='${f.assignment}';
insert into public.submissions(assignment_id,student_id,title,body,version,status,request_id,created_at)
select h.id,'${f.mobile.id}','CI-MIXED-WRITING-'||h.item||'-'||v,
  repeat('수업 시간 검색을 검증하는 합성 글입니다. ',20),v,
  case when v=100 and h.item%2=0 then 'completed' else 'submitted' end,
  gen_random_uuid(),'2025-01-01'::timestamptz+(h.item*101+v)*interval '1 minute'
from mixed_history h cross join generate_series(1,100) v;
analyze public.submissions;
commit;`);

const starting = Promise.withResolvers<void>();
let activeStudentWrites = 0;
async function inspectTeacher({ client, classroom, startsWithSearch }: (typeof teachers)[number]) {
  await starting.promise;
  const overlapping = activeStudentWrites;
  if (!overlapping) throw Error("CI_MIXED_WRITE_OVERLAP_MISSING");
  async function measure<T extends { error: unknown }>(request: PromiseLike<T>, label: string) {
    const begin = performance.now();
    const result = await request;
    const ms = Math.round(performance.now() - begin);
    if (result.error) console.log(JSON.stringify({ failedTeacherRead: label, ms }));
    valid(result, label);
    return { result, ms };
  }
  const readSearch = () => measure(client.rpc("record_search_filtered", {
      p_kind: "writing", p_classroom: classroom, p_student: null, p_query: "CI-MIXED-WRITING-",
      p_from: null, p_to: null, p_status: "", p_page: 1, p_date_basis: "read", p_review: "",
    }), "CI_MIXED_SEARCH");
  const readReview = () => measure(client.rpc("review_queue_filtered", {
      p_classroom: classroom, p_kind: "writing", p_page: 1, p_student: "", p_mission: "CI 동시 조회 이력",
      p_wait_days: 0, p_version: "revision", p_include_body: false,
    }), "CI_MIXED_REVIEW");
  // One teacher starts in search while the other opens the queue.
  const firstReview = startsWithSearch ? null : await readReview();
  const search = await readSearch();
  const review = firstReview ?? await readReview();
  const matches = search.result.data, queue = review.result.data;
  const outside = (row: { classroom_id: string; body?: string }) => row.classroom_id !== classroom || "body" in row;
  if (matches?.total !== 10000 || matches.rows.length !== 25 || matches.rows.some(outside))
    throw Error("CI_MIXED_SEARCH_SCOPE");
  if (queue?.total !== 50 || queue.rows.length !== 20 ||
    queue.rows.some((row: { classroom_id: string; version: number }) => outside(row) || row.version !== 100))
    throw Error("CI_MIXED_REVIEW_SCOPE");
  const other = await client.rpc("review_queue_filtered", {
    p_classroom: classroom === classroomIds[0] ? classroomIds[2] : classroomIds[0],
    p_kind: "writing", p_page: 1, p_student: "", p_mission: "", p_wait_days: 0, p_version: "all", p_include_body: false,
  });
  if (other.error?.message !== "BF_FORBIDDEN") throw Error("CI_MIXED_FOREIGN_QUEUE");
  return { searchMs: search.ms, reviewMs: review.ms, overlappingStudentWrites: overlapping };
}
const prepared = await Promise.all(
  participants.map(async ({ user, client, loginMs }, i) => {
    const started = performance.now();
    const classroom = classroomIds[i % 3];
    const request = randomUUID(),
      payload = {
        classroomId: classroom,
        book: { title: "CI 동시사용 책", author: "합성 자료" },
        readOn: date,
        status: "completed",
        thought: "동시 요청에서 보존할 합성 생각 " + i,
      };
    const reading = await client.rpc("hub_command", {
      p_command: "reading_save",
      p_payload: payload,
      p_request_id: request,
    });
    valid(reading, "CI_LOAD_READING");
    const again = await client.rpc("hub_command", {
      p_command: "reading_save",
      p_payload: payload,
      p_request_id: request,
    });
    valid(again, "CI_LOAD_RETRY");
    if (reading.data.id !== again.data.id) throw Error("CI_LOAD_DUPLICATE");
    const submit = randomUUID(),
      title = "CI 동시 제출 " + i,
      body =
        "함께 읽고 생각을 나누었습니다. 이 글은 동시 사용 검사를 위한 합성 문장입니다.";
    const args = {
      p_assignment_id: assignmentIds[i % 3],
      p_title: title,
      p_body: body,
      p_request_id: submit,
    };
    return { user, client, classroom, args, elapsed: loginMs + performance.now() - started };
  }),
);
async function submitStudent(entry: (typeof prepared)[number]) {
  const begin = performance.now();
  activeStudentWrites++;
  if (activeStudentWrites >= 5) starting.resolve();
  try {
    const result = await entry.client.rpc("submit_work", entry.args);
    valid(result, "CI_LOAD_SUBMIT");
    return { ...entry, id: result.data.id as string, elapsed: entry.elapsed + performance.now() - begin };
  } finally {
    activeStudentWrites--;
  }
}
const teacherFlows = Promise.all(teachers.map(inspectTeacher));
const studentFlows = Promise.all(prepared.map(submitStudent));
// Release the waiting teacher checks even after an early student-flow failure.
void studentFlows.then(() => starting.resolve(), () => starting.resolve());
let written: Awaited<ReturnType<typeof submitStudent>>[];
let teacherReads: { searchMs: number; reviewMs: number; overlappingStudentWrites: number }[];
try {
  [written, teacherReads] = await Promise.all([studentFlows, teacherFlows]);
} finally {
  fixtureSql(`begin;
    delete from public.submissions where assignment_id in (${historyScope});
    delete from public.assignments where id in (${historyScope});
    delete from public.enrollments where student_id='${f.mobile.id}' and classroom_id in ('${classroomIds[1]}','${classroomIds[2]}');
    commit;
    vacuum analyze public.submissions;`);
}
// Retry, attendance, and re-login remain separate from the simultaneous first submissions.
const durations = await Promise.all(written.map(async ({ user, client, classroom, args, id, elapsed }) => {
  const begin = performance.now();
  const again = await client.rpc("submit_work", args);
  valid(again, "CI_LOAD_SUBMIT_RETRY");
  if (again.data.id !== id) throw Error("CI_LOAD_SUBMISSION_DUPLICATE");
  const attendance = {
    p_command: "attendance", p_payload: { classroomId: classroom }, p_request_id: randomUUID(),
  };
  valid(await client.rpc("hub_command", attendance), "CI_LOAD_ATTENDANCE");
  valid(await client.rpc("hub_command", attendance), "CI_LOAD_ATTENDANCE_RETRY");
  const own = await client.from("reading_logs").select("student_id");
  valid(own, "CI_LOAD_RLS");
  if (own.data?.some((x) => x.student_id !== user.id)) throw Error("CI_LOAD_TENANT_LEAK");
  valid(await client.auth.signOut(), "CI_LOAD_SIGN_OUT");
  valid(await client.auth.signInWithPassword({ email: user.email, password: user.password }), "CI_LOAD_RELOGIN");
  return elapsed + performance.now() - begin;
}));
const ids = users.map((x) => x.id);
const readings = await admin
    .from("reading_logs")
    .select("id")
    .eq("book->>title", "CI 동시사용 책")
    .in("student_id", ids),
  submissions = await admin
    .from("submissions")
    .select("id")
    .in("student_id", ids),
  events = await admin
    .from("activity_events")
    .select("id")
    .eq("kind", "attendance")
    .in("student_id", ids);
for (const r of [readings, submissions, events])
  if (r.error || r.data.length !== studentCount)
    throw Error("CI_LOAD_PERSISTENCE_MISMATCH");
durations.sort((a, b) => a - b);
const p95 = Math.round(durations[Math.ceil(durations.length * 0.95) - 1]);
if (p95 > 60000) throw Error("CI_LOAD_LATENCY_BUDGET");
console.log(
  JSON.stringify({
    environment: "isolated-github-runner",
    concurrentStudents: studentCount,
    classrooms: 3,
    historicalReadings: studentCount * 30,
    readings: studentCount,
    submissions: studentCount,
    attendance: studentCount,
    duplicateRecords: 0,
    foreignRecords: 0,
    flowP95Ms: p95,
    syntheticSubmissionHistory: historicalAssignmentIds.length * 100,
    teacherReads,
    poolWaitRetries,
    schoolHardwareVerified: false,
  }),
);
if (teacherReads.some(read => read.searchMs >= 8000 || read.reviewMs >= 8000))
  throw Error("CI_MIXED_TEACHER_LATENCY_BUDGET");
