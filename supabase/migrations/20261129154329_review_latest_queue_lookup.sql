-- Reuse the authorized roster and seek one indexed submission version per assignment and student.
create or replace function public.review_queue_filtered(
  p_classroom uuid, p_kind text, p_page integer, p_student text, p_mission text,
  p_wait_days integer, p_version text, p_include_body boolean
) returns jsonb
language plpgsql stable security invoker set search_path='' set jit = off as $$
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
  ), roster as materialized (
    select e.classroom_id,e.student_id,p.display_name student_name
    from classes c join public.enrollments e on e.classroom_id=c.id and e.active
    join public.profiles p on p.id=e.student_id and p.account_active
      and p.consent_status='verified' and not p.must_change_password
  ), latest as materialized (
    select s.id,e.student_id,s.title,s.version,s.status,s.created_at,a.classroom_id,
      a.mission_snapshot->>'title' mission_title,e.student_name
    from classes c join public.assignments a on a.classroom_id=c.id
    join roster e on e.classroom_id=c.id
    cross join lateral (
      select id,title,version,status,created_at from public.submissions
      where assignment_id=a.id and student_id=e.student_id
      order by version desc limit 1
    ) s
  ), waiting as materialized (
    select 'writing'::text kind,id,classroom_id,student_id,student_name,title,version,created_at,mission_title
      from latest where status='submitted'
    union all
    select 'reading',r.id,r.classroom_id,r.student_id,e.student_name,r.book->>'title',
      0,r.created_at,null::text
    from public.reading_logs r join roster e on e.classroom_id=r.classroom_id and e.student_id=r.student_id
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
