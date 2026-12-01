-- A report picker may check its roster page and one selected student.
create function public.report_student_readiness(p_classroom uuid, p_students uuid[])
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.can_review_class(p_classroom) then raise exception 'BF_FORBIDDEN'; end if;
  if p_students is null or cardinality(p_students) > 51 then
    raise exception 'BF_INVALID_INPUT';
  end if;
  return coalesce((
    select jsonb_object_agg(p.id, case
      when not e.active or not p.account_active then 'inactive'
      when p.consent_status <> 'verified' then 'consent'
      when p.must_change_password then 'password'
      when private.staff_learning_visible(p.id, p_classroom) then 'ready'
      else 'unavailable'
    end)
    from public.enrollments e join public.profiles p on p.id = e.student_id
    where e.classroom_id = p_classroom and p.role = 'student' and p.id = any(p_students)
  ), '{}');
end $$;
revoke all on function public.report_student_readiness(uuid, uuid[]) from public, anon;
grant execute on function public.report_student_readiness(uuid, uuid[]) to authenticated;

-- Resolve title/version metadata for restored choices regardless of page.
-- Apply the same class, student, period and per-assignment latest completion
-- rules as the picker. Report creation still performs its own write checks.
create function public.report_selected_works(
  p_classroom uuid, p_student uuid, p_from date, p_until date, p_ids uuid[]
) returns table(id uuid, title text, version integer)
language plpgsql stable security invoker set search_path = '' as $$
begin
  if not private.can_review_class(p_classroom) or
    not private.staff_learning_visible(p_student, p_classroom)
  then raise exception 'BF_FORBIDDEN'; end if;
  if p_ids is null or cardinality(p_ids) > 3 or
    (p_from is null) <> (p_until is null) or p_from > p_until or p_until - p_from > 1096
  then raise exception 'BF_INVALID_INPUT'; end if;

  return query select s.id, s.title, s.version
  from public.submissions s join public.assignments a on a.id = s.assignment_id
  where a.classroom_id = p_classroom and s.student_id = p_student and s.id = any(p_ids)
    and s.status = 'completed'
    and (p_from is null or (s.created_at at time zone 'Asia/Seoul')::date between p_from and p_until)
    and not exists (
      select 1 from public.submissions newer where newer.assignment_id = s.assignment_id
        and newer.student_id = s.student_id and newer.status = 'completed' and newer.version > s.version
        and (p_from is null or (newer.created_at at time zone 'Asia/Seoul')::date between p_from and p_until)
    );
end $$;
revoke all on function public.report_selected_works(uuid, uuid, date, date, uuid[]) from public, anon;
grant execute on function public.report_selected_works(uuid, uuid, date, date, uuid[]) to authenticated;
