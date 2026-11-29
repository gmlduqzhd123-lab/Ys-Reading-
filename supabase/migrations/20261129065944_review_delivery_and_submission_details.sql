-- Retain the short status panel and provide the independent notifier's recovery window.
create or replace function public.service_monitor_status() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'asOf', now(),
    'checks', coalesce((
      select jsonb_agg(to_jsonb(c) || jsonb_build_object('stale', checked_at < now() - interval '12 minutes'))
      from (select distinct on (source) source, checked_at, healthy, code
        from private.service_checks order by source, checked_at desc) c
    ), '[]'::jsonb),
    'incidents', coalesce((
      select jsonb_agg(to_jsonb(i) order by opened_at desc)
      from (select source, opened_at, closed_at, code from private.service_incidents
        order by opened_at desc limit 10) i
    ), '[]'::jsonb),
    'recentRecoveries', coalesce((
      select jsonb_agg(to_jsonb(i) order by opened_at)
      from (select source, opened_at, closed_at, code from private.service_incidents
        where source = 'supabase-cron' and closed_at >= now() - interval '7 days') i
    ), '[]'::jsonb)
  )
$$;

-- Keep listing independent of full text. The legacy callers can still hydrate
-- the current page without carrying bodies through the queue's joins and sorts.
create function public.review_queue_filtered(
  p_classroom uuid, p_kind text, p_page integer, p_student text, p_mission text,
  p_wait_days integer, p_version text, p_include_body boolean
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
    or p_include_body is null
    then raise exception 'BF_INVALID_INPUT'; end if;

  with classes as materialized (
    select id from public.classrooms where private.can_review_class(id) and term_state='open'
      and (p_classroom is null or id=p_classroom)
  ), latest as materialized (
    select distinct on(s.assignment_id,s.student_id)
      s.id,s.student_id,s.title,s.version,s.status,s.created_at,a.classroom_id,
      a.mission_snapshot->>'title' mission_title,p.display_name student_name
    from public.submissions s join public.assignments a on a.id=s.assignment_id
    join classes c on c.id=a.classroom_id
    join public.enrollments e on e.classroom_id=c.id and e.student_id=s.student_id and e.active
    join public.profiles p on p.id=s.student_id and p.account_active
      and p.consent_status='verified' and not p.must_change_password
    order by s.assignment_id,s.student_id,s.version desc
  ), waiting as materialized (
    select 'writing'::text kind,id,classroom_id,student_id,student_name,title,version,created_at,mission_title
      from latest where status='submitted'
    union all
    select 'reading',r.id,r.classroom_id,r.student_id,p.display_name,r.book->>'title',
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
    'rows',coalesce((select jsonb_agg(
      to_jsonb(x) || case when p_include_body then jsonb_build_object('body', case x.kind
        when 'writing' then (select s.body from public.submissions s where s.id=x.id)
        else (select r.thought || case when coalesce(r.question,'') = '' then ''
          else E'\n더 생각해 볼 질문: ' || r.question end from public.reading_logs r where r.id=x.id)
      end) else '{}'::jsonb end order by x.created_at,x.id)
      from(select * from matching order by created_at,id limit 20 offset (p_page-1)*20)x),'[]'),
    'presets',coalesce((select jsonb_agg(to_jsonb(x)-'created_at' order by x.created_at desc,x.id)
      from(select id,title,body,created_at from public.feedback_presets
        where teacher_id=auth.uid() order by created_at desc,id limit 100)x),'[]')
  ) into result;
  return result;
end $$;

revoke all on function public.review_queue_filtered(uuid,text,integer,text,text,integer,text,boolean) from public,anon;
grant execute on function public.review_queue_filtered(uuid,text,integer,text,text,integer,text,boolean) to authenticated;

create or replace function public.review_queue_filtered(
  p_classroom uuid, p_kind text, p_page integer, p_student text, p_mission text,
  p_wait_days integer, p_version text
) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select public.review_queue_filtered(p_classroom,p_kind,p_page,p_student,p_mission,p_wait_days,p_version,true)
$$;

-- Return the latest accepted submission for each task. Draft timestamps and
-- feedback on older versions are intentionally separate from that receipt.
create or replace function public.student_today_state(p_page integer default 1) returns jsonb
language plpgsql stable security invoker set search_path = '' as $$
declare result jsonb;
begin
  if not private.data_session() or not exists(select 1 from public.profiles where id=auth.uid() and role='student')
    then raise exception 'BF_FORBIDDEN'; end if;
  if p_page is null or p_page not between 1 and 100000
    then raise exception 'BF_INVALID_INPUT'; end if;
  with tasks as materialized (
    select a.id, a.classroom_id, a.mission_snapshot, a.due_at, a.created_at, s.version,
      case when s.id is not null then jsonb_build_object('id',s.id,'submittedAt',s.created_at,'status',s.status,'feedbackAt',null) end receipt,
      case when s.status='revision_requested' then 'revision' when s.status='submitted' then 'waiting'
        when d.id is not null and (length(btrim(d.title))>0 or length(btrim(d.body))>0)
          and (s.id is null or (d.updated_at>s.created_at and (btrim(d.title)<>btrim(s.title) or btrim(d.body)<>btrim(s.body)))) then 'draft'
        when s.status='completed' then 'completed' else 'new' end state
    from public.assignments a join public.classrooms c on c.id=a.classroom_id and c.term_state='open'
    left join lateral (select id,created_at,title,body,version,status from public.submissions
      where assignment_id=a.id and student_id=auth.uid() order by version desc limit 1) s on true
    left join public.drafts d on d.assignment_id=a.id and d.student_id=auth.uid()
  )
  select jsonb_build_object('asOf',now(),'page',p_page,'total',(select count(*) from tasks),
    'pendingClasses',(select count(*) from public.promotion_memberships where student_id=auth.uid() and activated_at is null),
    'tasks',coalesce((select jsonb_agg(to_jsonb(x)) from (
      select * from tasks order by case state when 'revision' then 1 when 'draft' then 2 when 'new' then 3 when 'waiting' then 4 else 5 end,
        due_at nulls last,created_at,id limit 8 offset (p_page-1)*8
    ) x),'[]'::jsonb)) into result;
  return result;
end $$;
