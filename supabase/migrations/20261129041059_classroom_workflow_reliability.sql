-- The signed notification receipt and the latest scheduled start are independent.
alter table private.delivery_observations add column scheduled_at timestamptz, add column schedule_gap_minutes integer;

create or replace function public.delivery_agent_report(p_payload text,p_signature text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare v jsonb;a private.backup_agents;seq bigint;at timestamptz;finished timestamptz;run bigint;fp text;expected bytea;given bytea;difference integer:=0;i integer;timing jsonb;scheduled timestamptz;gap integer;
begin
 if p_payload is null or octet_length(p_payload)>2000 or p_signature is null or p_signature!~'^[a-f0-9]{64}$' then raise exception 'BF_INVALID_INPUT';end if;
 v:=p_payload::jsonb;
 if jsonb_typeof(v) is distinct from 'object' then raise exception 'BF_INVALID_INPUT';end if;
 if (select count(*) from jsonb_object_keys(v - 'schedule'))<>7 or not(v?&array['version','agent','sequence','checkedAt','runId','notifiedAt','code'])
 or v->'version'<>'3'::jsonb or jsonb_typeof(v->'sequence')<>'number' or jsonb_typeof(v->'checkedAt')<>'string' or jsonb_typeof(v->'agent')<>'string'
 or v->>'code' is null or v->>'code' not in('OK','GITHUB_CHECK_DELAYED','GITHUB_NOTIFY_FAILED','GITHUB_STATUS_UNAVAILABLE','GITHUB_CHECK_RUNNING') then raise exception 'BF_INVALID_INPUT';end if;
 seq:=(v->>'sequence')::bigint;at:=(v->>'checkedAt')::timestamptz;finished:=(v->>'notifiedAt')::timestamptz;run:=(v->>'runId')::bigint;
 if seq not between 1 and 9007199254740991 or (v->>'sequence')::numeric<>seq or at<now()-interval '10 minutes' or at>now()+interval '1 minute'
 or(run is not null and(run not between 1 and 9007199254740991 or jsonb_typeof(v->'runId')<>'number' or (v->>'runId')::numeric<>run))
 or(finished is not null and(finished>now()+interval '1 minute' or jsonb_typeof(v->'notifiedAt')<>'string')) then raise exception 'BF_INVALID_INPUT';end if;
 if v->>'code' in('OK','GITHUB_CHECK_DELAYED') and(run is null or finished is null or(v->>'code'='OK' and finished<now()-interval '60 minutes')) then raise exception 'BF_INVALID_INPUT';end if;
 if v ? 'schedule' then
  timing:=v->'schedule';
  if jsonb_typeof(timing)<>'object' then raise exception 'BF_INVALID_INPUT';end if;
  if not(timing?&array['startedAt','gapMinutes']) or (select count(*) from jsonb_object_keys(timing))<>2
    or jsonb_typeof(timing->'startedAt')<>'string' or jsonb_typeof(timing->'gapMinutes') not in('number','null')
    then raise exception 'BF_INVALID_INPUT';end if;
  scheduled:=(timing->>'startedAt')::timestamptz;
  gap:=(timing->>'gapMinutes')::integer;
  if not isfinite(scheduled) or scheduled<'2020-01-01'::timestamptz or scheduled>at+interval '1 minute'
    or gap not between 0 and 5256000 then raise exception 'BF_INVALID_INPUT';end if;
 end if;
 select * into a from private.backup_agents where id=(v->>'agent')::uuid and active;
 if not found then raise exception 'BF_FORBIDDEN';end if;
 expected:=extensions.hmac(convert_to(p_payload,'UTF8'),a.secret,'sha256');given:=decode(p_signature,'hex');
 for i in 0..31 loop difference:=difference|(get_byte(expected,i)#get_byte(given,i));end loop;
 if difference<>0 then raise exception 'BF_FORBIDDEN';end if;
 perform 1 from private.backup_agents where id=a.id and active and secret=a.secret for update;
 if not found then raise exception 'BF_FORBIDDEN';end if;
 select * into a from private.backup_agents where id=a.id;
 fp:=encode(sha256(convert_to(p_payload,'UTF8')),'hex');
 if seq=a.last_sequence and fp=a.request_digest then return jsonb_build_object('accepted',true,'replayed',true);end if;
 if seq<=a.last_sequence then raise exception 'BF_IDEMPOTENCY_CONFLICT';end if;
 update private.backup_agents set last_sequence=seq,request_digest=fp where id=a.id;
 insert into private.delivery_observations(agent_id,observed_at,run_id,notified_at,code,scheduled_at,schedule_gap_minutes)
 values(a.id,at,run,finished,v->>'code',scheduled,gap)
 on conflict(agent_id) do update set observed_at=excluded.observed_at,run_id=excluded.run_id,
   notified_at=excluded.notified_at,code=excluded.code,scheduled_at=excluded.scheduled_at,
   schedule_gap_minutes=excluded.schedule_gap_minutes;
 return jsonb_build_object('accepted',true,'replayed',false);
exception when invalid_text_representation or datetime_field_overflow or numeric_value_out_of_range then raise exception 'BF_INVALID_INPUT';
end $$;
revoke all on function public.delivery_agent_report(text,text) from public;
grant execute on function public.delivery_agent_report(text,text) to anon,authenticated;
create or replace function public.service_delivery_health() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare d private.delivery_observations;code text;
begin
 select r.* into d from private.delivery_observations r join private.backup_agents a on a.id=r.agent_id and a.active order by r.observed_at desc limit 1;
 code:=case when not found then 'DELIVERY_SETUP_PENDING' when d.observed_at<now()-interval '45 minutes' or d.observed_at>now()+interval '1 minute' then 'DELIVERY_MONITOR_STALE'
 when d.code='OK' and d.notified_at<now()-interval '60 minutes' then 'GITHUB_CHECK_DELAYED' else d.code end;
 return jsonb_build_object('configured',d.agent_id is not null,'healthy',code='OK','code',code,'checkedAt',now(),'observedAt',d.observed_at,'notifiedAt',d.notified_at,'runId',d.run_id,
   'schedule',case when d.scheduled_at is not null then jsonb_build_object('startedAt',d.scheduled_at,
     'gapMinutes',d.schedule_gap_minutes,'elapsedMinutes',greatest(0,floor(extract(epoch from now()-d.scheduled_at)/60))::integer) end);
end $$;
revoke all on function public.service_delivery_health() from public;
grant execute on function public.service_delivery_health() to anon,authenticated;

-- Filter the pending queue before pagination, within the existing review permission.
create function public.review_queue_filtered(
  p_classroom uuid, p_kind text, p_page integer, p_student text, p_mission text,
  p_wait_days integer, p_version text
) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare result jsonb;
begin
  if not private.data_session() or not exists(select 1 from public.profiles where id=auth.uid() and role='teacher')
    then raise exception 'BF_FORBIDDEN'; end if;
  if p_classroom is not null and not private.can_review_class(p_classroom)
    then raise exception 'BF_FORBIDDEN'; end if;
  if p_kind is null or p_kind not in ('writing','reading')
    or p_page is null or p_page not between 1 and 100000
    or p_student is null or length(p_student)>80
    or p_mission is null or length(p_mission)>100
    or p_wait_days is null or p_wait_days not in (0,3,7,14)
    or p_version is null or p_version not in ('all','first','revision')
    then raise exception 'BF_INVALID_INPUT'; end if;

  with classes as materialized (
    select id from public.classrooms where private.can_review_class(id) and term_state='open'
      and (p_classroom is null or id=p_classroom)
  ), latest as materialized (
    select distinct on(s.assignment_id,s.student_id)
      s.id,s.student_id,s.title,s.body,s.version,s.status,s.created_at,a.classroom_id,
      a.mission_snapshot->>'title' mission_title,p.display_name student_name
    from public.submissions s join public.assignments a on a.id=s.assignment_id
    join classes c on c.id=a.classroom_id
    join public.enrollments e on e.classroom_id=c.id and e.student_id=s.student_id and e.active
    join public.profiles p on p.id=s.student_id and p.account_active
      and p.consent_status='verified' and not p.must_change_password
    order by s.assignment_id,s.student_id,s.version desc
  ), waiting as materialized (
    select 'writing'::text kind,id,classroom_id,student_id,student_name,title,body,version,created_at,mission_title
      from latest where status='submitted'
    union all
    select 'reading',r.id,r.classroom_id,r.student_id,p.display_name,r.book->>'title',
      r.thought||case when coalesce(r.question,'')='' then '' else E'\n더 생각해 볼 질문: '||r.question end,
      0,r.created_at,null::text
    from public.reading_logs r join classes c on c.id=r.classroom_id
    join public.enrollments e on e.classroom_id=c.id and e.student_id=r.student_id and e.active
    join public.profiles p on p.id=r.student_id and p.account_active
      and p.consent_status='verified' and not p.must_change_password
    where r.status='completed' and r.verified_at is null
  ), matching as materialized (
    select * from waiting where kind=p_kind
      and (p_student='' or strpos(lower(student_name),lower(p_student))>0)
      and (p_wait_days=0 or created_at<=now()-make_interval(days=>p_wait_days))
      and (kind='reading' or (
        (p_mission='' or strpos(lower(coalesce(mission_title,'')),lower(p_mission))>0)
        and (p_version='all' or (p_version='first' and version=1) or (p_version='revision' and version>1))
      ))
  )
  select jsonb_build_object('asOf',now(),'kind',p_kind,'page',p_page,'classroom',p_classroom,
    'total',(select count(*) from matching),
    'totals',jsonb_build_object('writing',(select count(*) from waiting where kind='writing'),
      'reading',(select count(*) from waiting where kind='reading'),
      'revision',(select count(*) from latest where status='revision_requested')),
    'rows',coalesce((select jsonb_agg(to_jsonb(x) order by x.created_at,x.id)
      from(select * from matching order by created_at,id limit 20 offset (p_page-1)*20)x),'[]'),
    'presets',coalesce((select jsonb_agg(to_jsonb(x)-'created_at' order by x.created_at desc,x.id)
      from(select id,title,body,created_at from public.feedback_presets
        where teacher_id=auth.uid() order by created_at desc,id limit 100)x),'[]')
  ) into result;
  return result;
end $$;
revoke all on function public.review_queue_filtered(uuid,text,integer,text,text,integer,text) from public,anon;
grant execute on function public.review_queue_filtered(uuid,text,integer,text,text,integer,text) to authenticated;

create or replace function public.review_queue_state(
  p_classroom uuid default null, p_kind text default 'writing', p_page integer default 1
) returns jsonb
language sql stable security invoker set search_path='' as $$
  select public.review_queue_filtered(p_classroom,p_kind,p_page,'','',0,'all')
$$;



-- The search still matches words in full records; only the visible page of summaries is returned.
create function public.record_search_summary(p_kind text default '',p_classroom uuid default null,p_student uuid default null,
p_query text default '',p_from date default null,p_to date default null,p_status text default '',p_page integer default 1)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare result jsonb;pattern text;begin
 if not private.data_session() then raise exception 'BF_FORBIDDEN';end if;
 if p_kind is null or p_kind not in('','reading','writing','draft') or p_status is null or p_status not in('','reading','completed','submitted','revision_requested','draft') or p_query is null or length(p_query)>100 or p_page is null or p_page not between 1 and 100000 or p_from>p_to then raise exception 'BF_INVALID_INPUT';end if;
 if p_classroom is not null and not(private.staff_permission(p_classroom,'read') or private.is_active_student(p_classroom)) then raise exception 'BF_FORBIDDEN';end if;
 pattern:='%'||replace(replace(replace(btrim(p_query),E'\\',E'\\\\'),'%',E'\\%'),'_',E'\\_')||'%';
 with matches as materialized(select r.kind,r.id,r.recorded_on,r.updated_at from public.learning_record_index r where(p_kind='' or r.kind=p_kind) and(p_classroom is null or r.classroom_id=p_classroom) and(p_student is null or r.student_id=p_student) and(p_status='' or r.status=p_status) and(p_from is null or r.recorded_on>=p_from) and(p_to is null or r.recorded_on<=p_to) and(p_query='' or(coalesce(r.title,'')||' '||r.body||' '||r.question||' '||coalesce(r.activity,'')||' '||r.student_name) ilike pattern escape E'\\')),
 selected as(select * from matches order by recorded_on desc,updated_at desc,id,kind limit 25 offset(p_page-1)*25)
 select jsonb_build_object('total',(select count(*) from matches),'page',p_page,'pageSize',25,'rows',coalesce((select jsonb_agg(to_jsonb(x)) from(select r.kind,r.id,r.classroom_id,r.student_name,r.title,r.recorded_on,r.status,r.version,r.assignment_id,r.activity
   from selected s cross join lateral(
     select r.kind,r.id,r.classroom_id,r.student_name,r.title,r.recorded_on,r.status,r.version,r.assignment_id,r.activity
     from public.learning_record_index r where r.id=s.id and r.kind=s.kind limit 1
   ) r order by s.recorded_on desc,s.updated_at desc,s.id,s.kind)x),'[]')) into result;return result;
end $$;

revoke all on function public.record_search_summary(text,uuid,uuid,text,date,date,text,integer) from public,anon;
grant execute on function public.record_search_summary(text,uuid,uuid,text,date,date,text,integer) to authenticated;
