-- Return the dates and review flag for the currently visible page.
create or replace function public.record_search_summary(
  p_kind text default '', p_classroom uuid default null, p_student uuid default null,
  p_query text default '', p_from date default null, p_to date default null,
  p_status text default '', p_page integer default 1
) returns jsonb
language plpgsql stable security invoker set search_path = '' as $$
declare result jsonb; pattern text;
begin
  if not private.data_session() then raise exception 'BF_FORBIDDEN'; end if;
  if p_kind is null or p_kind not in ('','reading','writing','draft') or
    p_status is null or p_status not in ('','reading','completed','submitted','revision_requested','draft') or
    p_query is null or length(p_query)>100 or p_page is null or p_page not between 1 and 100000 or p_from>p_to
    then raise exception 'BF_INVALID_INPUT'; end if;
  if p_classroom is not null and
    not (private.staff_permission(p_classroom,'read') or private.is_active_student(p_classroom))
    then raise exception 'BF_FORBIDDEN'; end if;

  pattern := '%'||replace(replace(replace(btrim(p_query),E'\\',E'\\\\'),'%',E'\\%'),'_',E'\\_')||'%';
  with matches as materialized (
    select r.kind,r.id,r.recorded_on,r.updated_at
    from public.learning_record_index r
    where (p_kind='' or r.kind=p_kind)
      and (p_classroom is null or r.classroom_id=p_classroom)
      and (p_student is null or r.student_id=p_student)
      and (p_status='' or r.status=p_status)
      and (p_from is null or r.recorded_on>=p_from)
      and (p_to is null or r.recorded_on<=p_to)
      and (p_query='' or (coalesce(r.title,'')||' '||r.body||' '||r.question||' '||
        coalesce(r.activity,'')||' '||r.student_name) ilike pattern escape E'\\')
  ), selected as (
    select * from matches order by recorded_on desc,updated_at desc,id,kind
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
        ) r order by s.recorded_on desc,s.updated_at desc,s.id,s.kind
      ) x
    ),'[]'::jsonb)
  ) into result;
  return result;
end $$;
