import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { randomUUID,randomBytes } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { missions } from "../src/lib/missions";
import { totp } from "../e2e/totp";
if (process.env.GITHUB_ACTIONS !== "true") throw Error("ISOLATED_CI_ONLY");
const config = JSON.parse(
  execFileSync("npx", ["--no-install", "supabase", "status", "-o", "json"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }),
);
const url = config.API_URL,
  key = config.ANON_KEY;
if (!/^http:\/\/(127\.0\.0\.1|localhost):54321$/.test(url))
  throw Error("LOCAL_TEST_PROJECT_REQUIRED");
let workerReady = false;
for (let attempt = 0; attempt < 40; attempt++) {
  try {
    const r = await fetch(url + "/functions/v1/account-operations");
    if (r.status === 405) {
      workerReady = true;
      break;
    }
  } catch {}
  await new Promise((resolve) => setTimeout(resolve, 1500));
}
if (!workerReady) throw Error("CI_WORKER_NOT_READY");
const admin = createClient(url, config.SERVICE_ROLE_KEY, {
    auth: { persistSession: false },
  }),
  password = "Bookforest-CI-Only-482!aA",
  nextPassword = "Bookforest-CI-Next-837!aA";
async function result<R extends { data: unknown; error: unknown }>(
  r: R,
  label: string,
): Promise<R["data"]> {
  if (r.error) {
    const e = r.error as { code?: string; status?: number };
    throw Error(
      label +
        ":" +
        String(e.code ?? "unknown")
          .replace(/[^a-zA-Z0-9_]/g, "")
          .slice(0, 80) +
        ":" +
        (e.status ?? 0),
    );
  }
  return r.data;
}
const accounts = [];
for (const kind of ["operator", "teacher"]) {
  const email = `ci.${kind}.${randomUUID()}@example.com`,
    r = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { display_name: "CI " + kind },
    });
  if (r.error || !r.data.user) throw Error("CI_AUTH_CREATE");
  accounts.push({ kind, email, password, id: r.data.user.id });
}
const ids = accounts.map((x) => "'" + x.id + "'").join(",");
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
    input: `update public.profiles set role='teacher',consent_status='verified' where id in (${ids});select public.bootstrap_operator('${accounts[0].id}');`,
    stdio: ["pipe", "pipe", "pipe"],
  },
);
const seeded = await admin.from("missions").upsert(
  missions.map((m) => ({
    id: m.id,
    slug: m.slug,
    title: m.title,
    theme: m.theme,
    grade_band: m.grade_band,
    prompt: m.prompt,
    description: m.description,
    minutes: m.minutes,
    requires_revision: m.requires_revision,
    steps: m.steps,
    kind: m.kind,
  })),
);
if (seeded.error) throw Error("CI_MISSION_SEED");
const teacher = createClient(url, key, { auth: { persistSession: false } });
await result(
  await teacher.auth.signInWithPassword({ email: accounts[1].email, password }),
  "CI_TEACHER_LOGIN",
);
const cls = await result(
  await teacher.rpc("create_classroom", { p_name: "CI 검증 학급" }),
  "CI_CLASS_CREATE",
);
await result(
  await teacher.rpc("growth_term_command", {
    p_command: "configure",
    p_payload: {
      classroomId: cls.id,
      revision: 0,
      year: 2026,
      semester: 2,
      grade: 3,
    },
    p_request_id: randomUUID(),
  }),
  "CI_TERM",
);
const assignment = await result(
  await teacher.rpc("assign_mission", {
    p_classroom_id: cls.id,
    p_mission_id: missions.find(
      (m) => !m.requires_revision && m.kind === "writing",
    )!.id,
  }),
  "CI_ASSIGN",
);
const loginId = "ci" + randomUUID().replaceAll("-", "").slice(0, 12);
async function edge(client: typeof teacher, input: unknown) {
  const session = (await client.auth.getSession()).data.session!;
  const r = await fetch(url + "/functions/v1/account-operations", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + session.access_token,
      apikey: key,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(input),
  });
  const data = await r.json();
  if (!r.ok || !data.ok) throw Error("CI_EDGE_" + (data.code ?? "FAILED"));
  return data;
}
await edge(teacher, {
  kind: "create_students",
  requestId: randomUUID(),
  classroomId: cls.id,
  students: [{ loginId, name: "CI 새싹", password }],
});
const roster = await result(
  await teacher.rpc("operations_workspace", {
    p_classroom: cls.id,
    p_filters: {},
  }),
  "CI_ROSTER",
);
const studentId = roster.students[0].id;
const student = createClient(url, key, { auth: { persistSession: false } });
await result(
  await student.auth.signInWithPassword({
    email: loginId + "@students.bookforest.invalid",
    password,
  }),
  "CI_STUDENT_LOGIN",
);
await edge(student, {
  kind: "change_password",
  requestId: randomUUID(),
  currentPassword: password,
  password: nextPassword,
});
const date = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Seoul",
}).format(new Date());
await result(
  await teacher.rpc("operations_command", {
    p_command: "consent_request",
    p_payload: {
      studentId,
      classroomId: cls.id,
      method: "paper",
      reference: "CI-SYNTHETIC-CONSENT",
      confirmedOn: date,
    },
    p_request_id: randomUUID(),
  }),
  "CI_CONSENT",
);
await result(
  await teacher.rpc("hub_command", {
    p_command: "shop_create",
    p_payload: {
      classroomId: cls.id,
      name: "CI 별 상품",
      price: 3,
      stock: 10,
      kind: "privilege",
    },
    p_request_id: randomUUID(),
  }),
  "CI_SHOP",
);
const operator = createClient(url, key, { auth: { persistSession: false } });
await result(
  await operator.auth.signInWithPassword({
    email: accounts[0].email,
    password,
  }),
  "CI_OPERATOR_LOGIN",
);
const enrollment = await operator.auth.mfa.enroll({
  factorType: "totp",
  friendlyName: "CI only",
});
if (enrollment.error) throw Error("CI_MFA_ENROLL");
await result(
  await operator.auth.mfa.challengeAndVerify({
    factorId: enrollment.data.id,
    code: totp(enrollment.data.totp.secret),
  }),
  "CI_MFA_VERIFY",
);
fs.mkdirSync("e2e/.runtime", { recursive: true, mode: 0o700 });
const mobileLogin = "mobile" + randomUUID().replaceAll("-", "").slice(0, 12);
const mobileUser = await admin.auth.admin.createUser({
  email: mobileLogin + "@students.bookforest.invalid",
  password: nextPassword,
  email_confirm: true,
  user_metadata: { display_name: "CI 모바일 학생" },
});
if (mobileUser.error || !mobileUser.data.user) throw Error("CI_MOBILE_ACCOUNT");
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
    input: `update public.profiles set consent_status='verified',must_change_password=false where id='${mobileUser.data.user.id}';insert into public.enrollments(classroom_id,student_id) values('${cls.id}','${mobileUser.data.user.id}');`,
    stdio: ["pipe", "pipe", "pipe"],
  },
);
const workshopLogin='workshop'+randomUUID().replaceAll('-','').slice(0,12),workshopClass=randomUUID();
const workshopUser=await admin.auth.admin.createUser({email:workshopLogin+'@students.bookforest.invalid',password:nextPassword,email_confirm:true,user_metadata:{display_name:'CI 공방 학생'}});
if(workshopUser.error||!workshopUser.data.user)throw Error('CI_WORKSHOP_ACCOUNT');
execFileSync('docker',['exec','-i','supabase_db_bookforest','psql','-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1','-q'],{input:`update public.profiles set consent_status='verified',must_change_password=false where id='${workshopUser.data.user.id}';insert into public.classrooms(id,name,teacher_id,created_at) values('${workshopClass}','CI 수업 공방','${accounts[1].id}','2020-01-01');insert into public.enrollments(classroom_id,student_id) values('${workshopClass}','${workshopUser.data.user.id}');`,stdio:['pipe','pipe','pipe']});
const workshopTouch:Record<string,string>={};
for(const engine of ['android-chrome','webkit-mobile']){const id=randomUUID();workshopTouch[engine]=id;execFileSync('docker',['exec','-i','supabase_db_bookforest','psql','-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1','-q'],{input:`insert into public.classrooms(id,name,teacher_id,created_at) values('${id}','CI 모바일 공방','${accounts[1].id}','2019-01-01');insert into public.enrollments(classroom_id,student_id) values('${id}','${workshopUser.data.user.id}');`,stdio:['pipe','pipe','pipe']});}
const workshopAssignment = await result(await teacher.rpc("assign_mission", {
  p_classroom_id: workshopClass,
  p_mission_id: missions.find(m => !m.requires_revision && m.kind === "writing")!.id,
}), "CI_WORKSHOP_ASSIGN");
// The revision target is older than all 31 competing assignments and is
// outside the first page even though it belongs at the top of Today.
execFileSync("docker", ["exec", "-i", "supabase_db_bookforest", "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-q"], {
  input: `
    insert into public.assignments (classroom_id,mission_id,mission_snapshot,due_at,created_at)
    select classroom_id,mission_id,mission_snapshot,due_at,created_at+n*interval '1 second'
    from public.assignments cross join generate_series(1,31) as n
    where id='${workshopAssignment.id}';
    insert into public.submissions (assignment_id,student_id,title,body,version,status,request_id)
    values ('${workshopAssignment.id}','${workshopUser.data.user.id}','CI 공방 제출','우선순위 확인용 합성 글입니다.',1,'revision_requested','${randomUUID()}');
  `,
  stdio: ["pipe", "pipe", "pipe"],
});
const navigationClassroom = randomUUID();
const engines = ["chromium", "webkit-mobile", "android-chrome"] as const;
const firstLogins = engines.map(engine => ({
  engine,
  loginId: "first" + randomUUID().replaceAll("-", "").slice(0, 12),
  name: "CI " + engine,
  password,
}));
const reviewRecords = ["CI 검토할 첫 글", "CI 검토할 둘째 글"].map((title, index) => ({
  id: randomUUID(), title, loginId: "draft" + randomUUID().replaceAll("-", "").slice(0, 12),
  name: "CI 초안 확인용 학생 " + (index + 1),
}));
const reviewReceiptRecords = engines.map((engine, index) => ({
  engine, id: randomUUID(), title: "CI 검토 접수 복구 " + (index + 1),
  loginId: "receipt" + randomUUID().replaceAll("-", "").slice(0, 12),
  name: "CI 검토 접수 학생 " + (index + 1),
}));
const filterStudent = {
  loginId: "filter" + randomUUID().replaceAll("-", "").slice(0, 12),
  name: "CI 검토 필터 학생",
  title: "CI 오래 기다린 재제출",
};
function fixtureSql(input: string) {
  execFileSync("docker", ["exec", "-i", "supabase_db_bookforest", "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-q"], {
    input, stdio: ["pipe", "pipe", "pipe"],
  });
}
fixtureSql(`insert into public.classrooms(id,name,teacher_id,created_at)
  values('${navigationClassroom}','CI 화면 이동 검증','${accounts[1].id}','2018-01-01');`);
await edge(teacher, {
  kind: "create_students", requestId: randomUUID(), classroomId: navigationClassroom,
  students: [...firstLogins, ...reviewRecords, ...reviewReceiptRecords, filterStudent].map(({ loginId, name }) => ({ loginId, name, password })),
});
fixtureSql(`update public.profiles set consent_status='verified' where id in
  (select student_id from public.enrollments where classroom_id='${navigationClassroom}');`);
const navigationMission = missions.find(m => !m.requires_revision && m.kind === "writing")!;
const navigationAssignment = await result(await teacher.rpc("assign_mission", {
  p_classroom_id: navigationClassroom,
  p_mission_id: navigationMission.id,
}), "CI_NAVIGATION_ASSIGN");
fixtureSql([...reviewRecords, ...reviewReceiptRecords].map(record => `
  update public.profiles set must_change_password=false where id=
    (select id from auth.users where email='${record.loginId}@students.bookforest.invalid');
  insert into public.submissions(id,assignment_id,student_id,title,body,version,status,request_id)
  select '${record.id}','${navigationAssignment.id}',id,'${record.title}','교사 초안 분리를 확인하는 합성 글입니다.',1,'submitted','${randomUUID()}'
  from auth.users where email='${record.loginId}@students.bookforest.invalid';`).join("\n"));
fixtureSql(`update public.profiles set must_change_password=false where id=
  (select id from auth.users where email='${filterStudent.loginId}@students.bookforest.invalid');
  insert into public.submissions(assignment_id,student_id,title,body,version,status,request_id,created_at)
  select '${navigationAssignment.id}',u.id,p.title,'검토 필터용 합성 글입니다.',p.version,p.status,p.request::uuid,now()-make_interval(days=>p.waiting)
  from auth.users u cross join (values
    ('CI 먼저 제출한 글',1,'revision_requested','${randomUUID()}',12),
    ('${filterStudent.title}',2,'submitted','${randomUUID()}',8)
  ) p(title,version,status,request,waiting) where u.email='${filterStudent.loginId}@students.bookforest.invalid';
  insert into public.feedback(submission_id,teacher_id,body,decision)
  select id,'${accounts[1].id}','첫 제출판에 남긴 합성 피드백입니다.','revision_requested'
  from public.submissions where assignment_id='${navigationAssignment.id}' and title='CI 먼저 제출한 글';`);
const olderExportId = randomUUID();
fixtureSql(`insert into public.reading_logs(classroom_id,student_id,book,read_on,status,thought,created_at)
  select '${cls.id}','${mobileUser.data.user.id}',jsonb_build_object('title','CI 페이지 채움 '||n),'2023-03-01','reading',repeat('CI 목록에서 제외하는 긴 본문 ',180),'2023-03-02'
  from generate_series(1,75)n;
  insert into public.reading_logs(id,classroom_id,student_id,book,read_on,status,thought,created_at)
  values ('${olderExportId}','${cls.id}','${mobileUser.data.user.id}',jsonb_build_object('title','CI 다음 페이지 기록'),
  '2023-01-01','reading','내보내기 마지막 페이지 확인','2023-01-02');`);
const reportClassroom = randomUUID();
const reportStudent = await result(await admin.auth.admin.createUser({
  email: "ci.report." + randomUUID() + "@example.com",
  password: nextPassword,
  email_confirm: true,
  user_metadata: { display_name: "CI 대표 작품 학생" },
}), "CI_REPORT_STUDENT");
const pendingReportStudent = await result(await admin.auth.admin.createUser({
  email: "ci.report.pending." + randomUUID() + "@example.com",
  password: nextPassword,
  email_confirm: true,
  user_metadata: { display_name: "CI 대표 작품 동의 대기" },
}), "CI_PENDING_REPORT_STUDENT");
const reportReviewerEmail = "ci.report.reviewer." + randomUUID() + "@example.com";
const reportReviewer = await result(await admin.auth.admin.createUser({
  email: reportReviewerEmail,
  password: nextPassword,
  email_confirm: true,
  user_metadata: { display_name: "CI 보고서 공동교사" },
}), "CI_REPORT_REVIEWER");
if (!reportStudent.user || !pendingReportStudent.user || !reportReviewer.user)
  throw Error("CI_REPORT_ACCOUNT_MISSING");
const reportStudentId = reportStudent.user.id;
const reportReviewerId = reportReviewer.user.id;
fixtureSql(`
  update public.profiles set consent_status='verified',must_change_password=false where id='${reportStudentId}';
  update public.profiles set role='teacher',consent_status='verified',must_change_password=false
  where id='${reportReviewerId}';
  insert into public.classrooms(id,name,teacher_id,created_at)
  values('${reportClassroom}','햇살 보고서 검사 학급','${accounts[1].id}','2020-01-02');
  insert into private.classroom_staff(classroom_id,user_id,permissions,expires_at)
  values('${reportClassroom}','${reportReviewerId}',array['review'],now()+interval '1 day');
  insert into public.enrollments(classroom_id,student_id)
  values('${reportClassroom}','${reportStudentId}'),('${reportClassroom}','${pendingReportStudent.user.id}');
  with seed as (
    select gen_random_uuid() as id, n
    from generate_series(1,21) n
  ), assigned as (
    insert into public.assignments(id,classroom_id,mission_id,mission_snapshot)
    select seed.id,'${reportClassroom}',m.id,to_jsonb(m) from seed
    cross join public.missions m where m.id='${navigationMission.id}'
    returning id
  )
  insert into public.submissions(assignment_id,student_id,version,status,title,body,created_at,request_id)
  select assigned.id,'${reportStudentId}',1,'completed','CI 보고서 작품 ' || seed.n,
    '대표 작품 선택을 검증하는 합성 글입니다.','2026-01-01'::timestamptz+seed.n*interval '1 day',gen_random_uuid()
  from assigned join seed using(id);

  with archive_fixtures as (
    select n,
      case when n<=11 then 'CI 1월 검토 '||lpad(n::text,2,'0')
        when n=12 then 'CI 3월 검토' when n=13 then 'CI 1월 초안'
        when n=14 then 'CI 1월 공개 취소' else 'CI 학급 전체 기간' end title,
      case when n=12 then '2026-03-01'::date when n<>15 then '2026-01-01'::date end covered_from,
      case when n=12 then '2026-03-31'::date when n<>15 then '2026-01-31'::date end covered_until
    from generate_series(1,15)n
  )
  insert into public.term_reports(classroom_id,student_id,created_by,title,teacher_note,snapshot,version,created_at)
  select '${reportClassroom}','${reportStudentId}','${accounts[1].id}',title,'보고서 보관함 검색용 합성 기록',
    jsonb_build_object('asOf','2026-04-05',
      'student',jsonb_build_object('id','${reportStudentId}','name','CI 대표 작품 학생'),
      'classroom',jsonb_build_object('id','${reportClassroom}','name','햇살 보고서 검사 학급','year',2026,'semester',1),
      'from',covered_from,'until',covered_until,
      'counts',jsonb_build_object('readingLogs',0,'completedBooks',0,'completedMissions',0,'resubmissions',0,
        'feedback',0,'xp',0,'attendanceDays',0),
      'badges',jsonb_build_array(),'works',jsonb_build_array()),
    n,'2026-04-05'::timestamptz+n*interval '1 second'
  from archive_fixtures;
  update public.term_reports
  set review_state=case when version=14 then 'withdrawn' else 'reviewed' end,reviewed_at=created_at
  where classroom_id='${reportClassroom}' and version<>13;
`);
fs.writeFileSync(
  "e2e/.runtime/fixtures.json",
  JSON.stringify({
    url,
    key,
    accounts,
    student: { loginId, password: nextPassword, id: studentId },
    mobile: {
      loginId: mobileLogin,
      password: nextPassword,
      id: mobileUser.data.user.id,
    },
    classroom: cls.id,
    workshopTouch,
    workshop:{classroom:workshopClass,assignment:workshopAssignment.id,student:{id:workshopUser.data.user.id,loginId:workshopLogin,password:nextPassword}},
    assignment: assignment.id,
    navigation: {
      classroom: navigationClassroom, assignment: navigationAssignment.id,
      firstLogins: Object.fromEntries(firstLogins.map(({ engine, loginId }) => [engine, { loginId, password, nextPassword }])),
      reviewRecords: reviewRecords.map(({ id, title }) => ({ id, title })),
      reviewReceiptRecords: Object.fromEntries(reviewReceiptRecords.map(({ engine, title }) => [engine, title])),
      filterRecord: { title: filterStudent.title, student: filterStudent.name, mission: navigationMission.title },
    },
    olderExportId,
    reportSelection: {
      classroom: reportClassroom, student: reportStudentId,
      reviewer: { email: reportReviewerEmail, password: nextPassword },
    },
    operatorSecret: enrollment.data.totp.secret,
  }),
  { mode: 0o600 },
);
execFileSync("docker",["exec","-i","supabase_db_bookforest","psql","-U","postgres","-d","postgres","-v","ON_ERROR_STOP=1","-q"],{input:`insert into public.reading_logs(classroom_id,student_id,book,read_on,status,thought) select '${cls.id}','${mobileUser.data.user.id}',jsonb_build_object('title','CI 묶음 기록 '||n),'2024-02-01'::date+(n-1),'reading','분할 내보내기 합성 자료' from generate_series(1,28)n;`,stdio:["pipe","pipe","pipe"]});
const budgetSecret=randomBytes(32).toString("hex");
console.log('::add-mask::'+budgetSecret);
const dbInfo=JSON.parse(execFileSync("docker",["inspect","supabase_db_bookforest"],{encoding:"utf8"}))[0];
const gateway=Object.values(dbInfo.NetworkSettings.Networks).map((v:any)=>String(v.Gateway)).find(v=>/^172\.[0-9.]+$/.test(v));
if(!gateway)throw Error("ISOLATED_WORKER_GATEWAY_REQUIRED");
execFileSync("docker",["exec","-i","supabase_db_bookforest","psql","-U","postgres","-d","postgres","-v","ON_ERROR_STOP=1","-q"],{input:`create extension if not exists pg_net with schema extensions; update private.zip_worker_config set url='http://${gateway}:3096/api/exports/worker' where singleton;`,stdio:["pipe","pipe","pipe"]});
execFileSync("docker",["exec","-i","supabase_db_bookforest","psql","-U","postgres","-d","postgres","-v","ON_ERROR_STOP=1","-q"],{input:`insert into private.api_request_keys values(true,decode('${budgetSecret}','hex')) on conflict(id) do update set secret=excluded.secret;`,stdio:["pipe","pipe","pipe"]});
if (process.env.GITHUB_ENV)
  fs.appendFileSync(
    process.env.GITHUB_ENV,
    `NEXT_PUBLIC_SUPABASE_URL=${url}\nNEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=${key}\nNEXT_PUBLIC_APP_URL=http://127.0.0.1:3096\nBOOKFOREST_E2E=1\nBOOKFOREST_LIMITER_SECRET=${budgetSecret}\n`,
  );
console.log(
  "Isolated CI fixtures ready. Production data and credentials were not used.",
);
