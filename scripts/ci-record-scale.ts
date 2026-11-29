import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { createClient } from "@supabase/supabase-js";
if (process.env.GITHUB_ACTIONS !== "true" || process.env.BOOKFOREST_E2E !== "1")
  throw Error("ISOLATED_CI_ONLY");
const f = JSON.parse(fs.readFileSync("e2e/.runtime/fixtures.json", "utf8"));
if (!/^http:\/\/(127\.0\.0\.1|localhost):54321$/.test(f.url))
  throw Error("LOCAL_TEST_PROJECT_REQUIRED");
const user = createClient(f.url, f.key, { auth: { persistSession: false } }),
  login = await user.auth.signInWithPassword({
    email: f.accounts[1].email,
    password: f.accounts[1].password,
  });
if (login.error || !login.data.session) throw Error("SCALE_LOGIN_FAILED");
const claims = JSON.parse(
    Buffer.from(
      login.data.session.access_token.split(".")[1],
      "base64url",
    ).toString(),
  ),
  quote = (s: string) => "'" + s.replaceAll("'", "''") + "'";
const fastActivity = `case when e.consent_status='verified' and e.account_active and not e.must_change_password then greatest(
 (select r.updated_at from public.learning_record_index r where r.kind='reading' and r.classroom_id=e.classroom_id and r.student_id=e.student_id order by r.updated_at desc limit 1),
 (select r.updated_at from public.learning_record_index r where r.kind='writing' and r.classroom_id=e.classroom_id and r.student_id=e.student_id order by r.updated_at desc limit 1),
 (select r.updated_at from public.learning_record_index r where r.kind='draft' and r.classroom_id=e.classroom_id and r.student_id=e.student_id order by r.updated_at desc limit 1)) else null end last_activity`;
const priorActivity =
  "recent_activity as materialized(select r.classroom_id,r.student_id,max(r.updated_at) last_activity from public.learning_record_index r join classes c on c.id=r.classroom_id group by r.classroom_id,r.student_id), ";
const baselineQueue = fs.readFileSync("supabase/migrations/20261129041059_classroom_workflow_reliability.sql", "utf8")
  .match(/create function public\.review_queue_filtered\([\s\S]+?end \$\$;/)?.[0]
  .replace("public.review_queue_filtered(", "pg_temp.review_queue_before(");
if (!baselineQueue) throw Error("QUEUE_BASELINE_MISSING");
// Each DO measures several calls. Allow time for the whole batch while enforcing
// the per-call budgets below. Hosted Supabase runs these queries with JIT off.
const sql = `begin;set local statement_timeout='45s';set local jit=off;
insert into public.reading_logs(classroom_id,student_id,book,read_on,status,thought) select '${f.classroom}','${f.mobile.id}',jsonb_build_object('title','CI-SCALE-'||n),'2025-01-01'::date+(n%365),'reading',repeat('합성 누적 자료입니다. ',30) from generate_series(1,30000)n;
insert into public.reading_logs(classroom_id,student_id,book,read_on,status,thought,created_at)
select '${f.classroom}','${f.mobile.id}',jsonb_build_object('title','CI-QUEUE-'||n),'2025-01-01','completed',
  repeat('합성 검토 본문 ',150),now()-interval '60 days' from generate_series(1,1500)n;
analyze public.reading_logs;create temp table scale_metrics(scenario text,ms numeric,total integer,returned integer,payload_bytes integer);grant all on scale_metrics to authenticated;
${baselineQueue}
do $baseline$declare d text;begin d:=pg_get_functiondef('public.teacher_overview(uuid,integer)'::regprocedure);d:=replace(d,${quote(fastActivity)},'ra.last_activity');if position('ra.last_activity' in d)=0 then raise exception 'BASELINE_ANCHOR_MISSING';end if;d:=replace(d,'students as materialized(select e.*,',${quote(priorActivity)}||'students as materialized(select e.*,');d:=replace(d,'from roster e)','from roster e left join recent_activity ra using(classroom_id,student_id))');d:=replace(d,'public.teacher_overview(','pg_temp.overview_before_v05(');execute d;end $baseline$;
set local role authenticated;
do $$declare started timestamptz;r jsonb;baseline jsonb;q text;label text;begin perform set_config('request.jwt.claim.sub','${f.accounts[1].id}',true);perform set_config('request.jwt.claims',${quote(JSON.stringify(claims))},true);
for q,label in select * from(values('','search_all'),('CI-SCALE-23456','search_selective'),('NO-SCALE-MATCH-UNIQUE','search_none'))x(q,label) loop
  started:=clock_timestamp();
  r:=public.record_search_summary('reading','${f.classroom}',null,q,null,null,'',1);
  if (label='search_all' and (r->>'total')::integer<31500)
    or (label='search_selective' and (r->>'total')::integer<>1)
    or (label='search_none' and (r->>'total')::integer<>0)
    or exists(select 1 from jsonb_array_elements(r->'rows') x where x?'body') then raise exception 'SCALE_RESULT_MISMATCH';end if;
  insert into scale_metrics values(label,round(extract(epoch from(clock_timestamp()-started))*1000),(r->>'total')::integer,jsonb_array_length(r->'rows'),octet_length(r::text));
end loop;
started:=clock_timestamp();baseline:=pg_temp.review_queue_before('${f.classroom}','reading',1,'','',0,'all');
insert into scale_metrics values('queue_before',round(extract(epoch from(clock_timestamp()-started))*1000),(baseline->>'total')::integer,jsonb_array_length(baseline->'rows'),octet_length(baseline::text));
started:=clock_timestamp();r:=public.review_queue_filtered('${f.classroom}','reading',1,'','',0,'all',false);
insert into scale_metrics values('queue_summary',round(extract(epoch from(clock_timestamp()-started))*1000),(r->>'total')::integer,jsonb_array_length(r->'rows'),octet_length(r::text));
if(r->>'total')::integer<1500 or jsonb_array_length(r->'rows')<>20 or octet_length(r::text)>=octet_length(baseline::text)
  or (baseline-'asOf')||jsonb_build_object('rows',(select jsonb_agg(x-'body' order by n) from jsonb_array_elements(baseline->'rows') with ordinality as a(x,n)))<>(r-'asOf')
  then raise exception 'SCALE_QUEUE_PAYLOAD_MISMATCH';end if;
started:=clock_timestamp();baseline:=pg_temp.overview_before_v05('${f.classroom}',1);insert into scale_metrics values('overview_before',round(extract(epoch from(clock_timestamp()-started))*1000),null,jsonb_array_length(baseline->'students'));
started:=clock_timestamp();r:=public.teacher_overview('${f.classroom}',1);insert into scale_metrics values('overview',round(extract(epoch from(clock_timestamp()-started))*1000),null,jsonb_array_length(r->'students'));if r<>baseline then raise exception 'OVERVIEW_RESULT_MISMATCH';end if;
started:=clock_timestamp();r:=public.classroom_workshop_query('${f.classroom}','evidence',1,jsonb_build_object('student','${f.mobile.id}','status','reading'));insert into scale_metrics values('workshop_evidence_all',round(extract(epoch from(clock_timestamp()-started))*1000),(r->>'total')::integer,jsonb_array_length(r->'items'));if(r->>'total')::integer<30000 or jsonb_array_length(r->'items')<>30 then raise exception 'WORKSHOP_PAGING_MISMATCH';end if;
started:=clock_timestamp();r:=public.classroom_workshop_query('${f.classroom}','evidence',1,jsonb_build_object('student','${f.mobile.id}','q','CI-SCALE-29999'));insert into scale_metrics values('workshop_evidence_selective',round(extract(epoch from(clock_timestamp()-started))*1000),(r->>'total')::integer,jsonb_array_length(r->'items'));if(r->>'total')::integer<>1 then raise exception 'WORKSHOP_SEARCH_MISMATCH';end if;
end $$;reset role;select jsonb_build_object('engine','isolated-native-PostgreSQL','syntheticRecords',31500,'metrics',(select jsonb_agg(to_jsonb(x)) from scale_metrics x));rollback;`;
const writingSql = `
begin;
set local statement_timeout='45s';
set local jit=off;
create temp table scale_writing_classes as
select scope,gen_random_uuid() id,
  case when scope=3 then '${f.accounts[0].id}'::uuid else '${f.accounts[1].id}'::uuid end owner
from generate_series(1,3) scope;
create temp table scale_writing_assignments as
select c.scope,c.id classroom,item,gen_random_uuid() id
from scale_writing_classes c cross join generate_series(1,100) item;
insert into public.classrooms(id,name,teacher_id)
select id,'CI 대량 글쓰기 학급 '||scope,owner from scale_writing_classes;
insert into public.enrollments(classroom_id,student_id)
select id,'${f.mobile.id}' from scale_writing_classes;
insert into public.assignments(id,classroom_id,mission_id,mission_snapshot)
select a.id,a.classroom,m.mission_id,jsonb_build_object('title','CI 대량 재제출 미션')
from scale_writing_assignments a cross join public.assignments m where m.id='${f.assignment}';
insert into public.submissions(assignment_id,student_id,title,body,version,status,request_id,created_at)
select a.id,'${f.mobile.id}',
  'CI-WRITING-'||a.scope||'-'||a.item||'-'||v||'-END',
  repeat('재제출 검색과 확인함을 검증하는 합성 본문입니다. ',60),v,
  case when v=100 and a.item%2=0 then 'completed' else 'submitted' end,
  gen_random_uuid(),'2025-01-01'::timestamptz+(a.item*101+v)*interval '1 minute'
from scale_writing_assignments a cross join generate_series(1,100) v;
analyze public.submissions;
create temp table scale_writing_metrics(scenario text,ms numeric,total integer,returned integer);
grant select on scale_writing_classes to authenticated;
grant all on scale_writing_metrics to authenticated;
set local role authenticated;
do $writing$
declare started timestamptz; r jsonb; own_class uuid; forbidden_class uuid;
begin
  perform set_config('request.jwt.claim.sub','${f.accounts[1].id}',true);
  perform set_config('request.jwt.claims',${quote(JSON.stringify(claims))},true);
  select id into own_class from scale_writing_classes where scope=2;
  select id into forbidden_class from scale_writing_classes where scope=3;

  started:=clock_timestamp();
  r:=public.record_search_summary('writing',null,null,'CI-WRITING-',null,null,'',1);
  insert into scale_writing_metrics values('writing_search_all_classes',
    round(extract(epoch from(clock_timestamp()-started))*1000),(r->>'total')::integer,jsonb_array_length(r->'rows'));
  if (r->>'total')::integer<>20000 or jsonb_array_length(r->'rows')<>25 or
    exists(select 1 from jsonb_array_elements(r->'rows') x where x?'body' or (x->>'classroom_id')::uuid=forbidden_class)
    then raise exception 'SCALE_WRITING_SCOPE_MISMATCH'; end if;

  started:=clock_timestamp();
  r:=public.record_search_summary('writing',own_class,null,'CI-WRITING-2-17-9-END',null,null,'',1);
  insert into scale_writing_metrics values('writing_search_exact_history',
    round(extract(epoch from(clock_timestamp()-started))*1000),(r->>'total')::integer,jsonb_array_length(r->'rows'));
  if (r->>'total')::integer<>1 or (r#>>'{rows,0,version}')::integer<>9 or
    (r#>>'{rows,0,classroom_id}')::uuid<>own_class then raise exception 'SCALE_WRITING_HISTORY_MISMATCH'; end if;
  r:=public.record_search_summary('writing',null,null,'CI-WRITING-3-17-9-END',null,null,'',1);
  if (r->>'total')::integer<>0 then raise exception 'SCALE_WRITING_FOREIGN_RESULT'; end if;
  begin
    perform public.record_search_summary('writing',forbidden_class,null,'CI-WRITING-',null,null,'',1);
    raise exception 'SCALE_WRITING_FOREIGN_CLASS_ALLOWED';
  exception when raise_exception then
    if sqlerrm<>'BF_FORBIDDEN' then raise; end if;
  end;

  started:=clock_timestamp();
  r:=public.review_queue_filtered(null,'writing',2,'','CI 대량 재제출 미션',0,'revision',false);
  insert into scale_writing_metrics values('writing_review_latest',
    round(extract(epoch from(clock_timestamp()-started))*1000),(r->>'total')::integer,jsonb_array_length(r->'rows'));
  if (r->>'total')::integer<>100 or jsonb_array_length(r->'rows')<>20 or
    exists(select 1 from jsonb_array_elements(r->'rows') x where
      (x->>'version')::integer<>100 or (x->>'classroom_id')::uuid=forbidden_class or x?'body')
    then raise exception 'SCALE_WRITING_LATEST_MISMATCH'; end if;
end $writing$;
reset role;
select jsonb_build_object('syntheticSubmissions',30000,'fixtureClassrooms',3,
  'metrics',(select jsonb_agg(to_jsonb(x)) from scale_writing_metrics x));
rollback;`;
function measure(input: string, track: "READING" | "WRITING") {
  try {
    const output = execFileSync(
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
        "-v",
        "VERBOSITY=verbose",
        "-Atq",
      ],
      {
        input,
        encoding: "utf8",
        stdio: ["pipe", "pipe", "pipe"],
        timeout: 120000,
        maxBuffer: 100000,
      },
    );
    return JSON.parse(output.trim());
  } catch (error) {
    const detail = String((error as { stderr?: unknown }).stderr ?? "");
    const code =
      detail.match(/\b(?:BF_|WORKSHOP_|SCALE_|OVERVIEW_)[A-Z0-9_]+\b/)?.[0] ??
      detail.match(/ERROR:\s+([A-Z0-9]{5}):/)?.[1] ??
      "SQL_FAILED";
    throw Error(track + "_RECORD_SCALE_" + code);
  }
}
const reading = measure(sql, "READING");
const writing = measure(writingSql, "WRITING");
console.log(JSON.stringify({ ...reading, writing }));
type Measurement = { scenario: string; ms: number };
const overBudget = [
  ...reading.metrics.filter((m: Measurement) => m.ms > 10000),
  // The production authenticated role's statement timeout is eight seconds.
  ...writing.metrics.filter((m: Measurement) => m.ms >= 8000),
].map((m: Measurement) => m.scenario);
if (overBudget.length) throw Error("SCALE_LATENCY_BUDGET_EXCEEDED:" + overBudget.join(","));
