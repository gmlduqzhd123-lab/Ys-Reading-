create function public.report_staff_name_search(
  p_classroom uuid, p_query text, p_page integer
) returns jsonb
language plpgsql stable security invoker set search_path = '' as $$
declare
  search_name text := lower(btrim(p_query));
begin
  if not private.staff_permission(p_classroom, 'read') then
    raise exception 'BF_FORBIDDEN';
  end if;
  if search_name is null or char_length(search_name) > 80 or
    p_page is null or p_page not between 1 and 100000
  then raise exception 'BF_INVALID_INPUT'; end if;

  return (
    with matches as materialized (
      select p.id, p.display_name
      from public.enrollments e
      join public.profiles p on p.id = e.student_id
      where e.classroom_id = p_classroom and p.role = 'student'
        and (search_name = '' or strpos(lower(p.display_name), search_name) > 0)
    ),
    visible_page as (
      select id, display_name from matches
      order by display_name, id offset (p_page - 1) * 30 limit 30
    )
    select jsonb_build_object(
      'students', coalesce((select jsonb_agg(to_jsonb(v) order by v.display_name, v.id)
        from visible_page v), '[]'::jsonb),
      'total', (select count(*) from matches)
    )
  );
end $$;
revoke all on function public.report_staff_name_search(uuid, text, integer) from public, anon;
grant execute on function public.report_staff_name_search(uuid, text, integer) to authenticated;
