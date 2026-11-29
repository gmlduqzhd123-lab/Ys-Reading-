-- Use one authorization and page-selection path for the original search and the expanded filters.
create function public.record_search_filtered(
  p_kind text, p_classroom uuid, p_student uuid, p_query text,
  p_from date, p_to date, p_status text, p_page integer, p_date_basis text, p_review text
) returns jsonb
language plpgsql stable security invoker set search_path = '' set jit = off as $$
declare result jsonb; pattern text;
begin
  if not private.data_session() then raise exception 'BF_FORBIDDEN'; end if;
  if p_kind is null or p_kind not in ('','reading','writing','draft') or
    p_status is null or p_status not in ('','reading','completed','submitted','revision_requested','draft') or
    p_query is null or length(p_query)>100 or p_page is null or p_page not between 1 and 100000 or p_from>p_to or
    p_date_basis is null or p_date_basis not in ('read','created') or
    p_review is null or p_review not in ('','pending','confirmed') or
    (p_kind <> 'reading' and (p_date_basis <> 'read' or p_review <> ''))
    then raise exception 'BF_INVALID_INPUT'; end if;
  if p_classroom is not null and
    not (private.staff_permission(p_classroom,'read') or private.is_active_student(p_classroom))
    then raise exception 'BF_FORBIDDEN'; end if;

  pattern := '%'||replace(replace(replace(btrim(p_query),E'\\',E'\\\\'),'%',E'\\%'),'_',E'\\_')||'%';
  with scoped_members as materialized (
    select p.id,p.display_name from public.profiles p
    where p_kind='writing' and p_classroom is not null and p.consent_status='verified'
      and (p_student is null or p_student=p.id)
      and (p.id=(select auth.uid()) or p.id in (
        select v.student_id from private.visible_learning_members() v where v.classroom_id=p_classroom
      ))
  ), scoped_assignments as materialized (
    select a.id,a.mission_snapshot->>'title' activity from public.assignments a
    where p_kind='writing' and p_classroom is not null and a.classroom_id=p_classroom
  ), candidates as not materialized (
    select r.kind,r.id,r.classroom_id,r.student_id,r.student_name,r.created_at,r.updated_at,
      r.recorded_on,r.title,r.body,r.question,r.status,r.activity,r.verified
    from public.learning_record_index r where p_kind<>'writing' or p_classroom is null
    union all
    select 'writing',s.id,p_classroom,s.student_id,m.display_name,s.created_at,s.created_at,
      (s.created_at at time zone 'Asia/Seoul')::date,s.title,s.body,'',s.status,a.activity,s.status='completed'
    from scoped_assignments a join public.submissions s on s.assignment_id=a.id
    join scoped_members m on m.id=s.student_id
  ), matches as materialized (
    select r.kind,r.id,r.updated_at,
      case when p_date_basis='created' then (r.created_at at time zone 'Asia/Seoul')::date
           else r.recorded_on end sort_on
    from candidates r
    where (p_kind='' or r.kind=p_kind)
      and (p_classroom is null or r.classroom_id=p_classroom)
      and (p_student is null or r.student_id=p_student)
      and (p_status='' or r.status=p_status)
      and (p_from is null or case when p_date_basis='created'
        then r.created_at >= (p_from::timestamp at time zone 'Asia/Seoul') else r.recorded_on>=p_from end)
      and (p_to is null or case when p_date_basis='created'
        then r.created_at < ((p_to + 1)::timestamp at time zone 'Asia/Seoul') else r.recorded_on<=p_to end)
      and (p_review='' or (p_review='pending' and r.status='completed' and not r.verified)
        or (p_review='confirmed' and r.verified))
      and case when p_query='' then true
        when r.body is not null and r.question is not null and r.student_name is not null
          and r.title ilike pattern escape E'\\' then true
        else (coalesce(r.title,'')||' '||r.body||' '||r.question||' '||
          coalesce(r.activity,'')||' '||r.student_name) ilike pattern escape E'\\'
      end
  ), selected as (
    select * from matches order by sort_on desc,updated_at desc,id,kind
    limit 25 offset (p_page-1)*25
  )
  select jsonb_build_object(
    'total',(select count(*) from matches),'page',p_page,'pageSize',25,
    'rows',coalesce((
      select jsonb_agg(to_jsonb(x))
      from (
        select r.*
        from selected s cross join lateral (
          select r.kind,r.id,r.classroom_id,r.student_name,r.title,r.recorded_on,r.status,
            r.version,r.assignment_id,r.activity,r.created_at,r.verified
          from public.learning_record_index r where r.id=s.id and r.kind=s.kind limit 1
        ) r order by s.sort_on desc,s.updated_at desc,s.id,s.kind
      ) x
    ),'[]'::jsonb)
  ) into result;
  return result;
end $$;

revoke all on function public.record_search_filtered(text,uuid,uuid,text,date,date,text,integer,text,text) from public,anon,service_role;
grant execute on function public.record_search_filtered(text,uuid,uuid,text,date,date,text,integer,text,text) to authenticated;

create or replace function public.record_search_summary(
  p_kind text default '', p_classroom uuid default null, p_student uuid default null,
  p_query text default '', p_from date default null, p_to date default null,
  p_status text default '', p_page integer default 1
) returns jsonb language sql stable security invoker set search_path = '' as $$
  select public.record_search_filtered(p_kind,p_classroom,p_student,p_query,p_from,p_to,p_status,p_page,'read','')
$$;
