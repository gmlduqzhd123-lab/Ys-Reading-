-- The legacy owner predicate allows the author or an assignment managed by
-- the current teacher. Resolve that assignment set once per statement.
alter policy submissions_read on public.submissions using (
  student_id = (select auth.uid())
  or assignment_id in (
    select a.id from public.assignments a where private.is_teacher(a.classroom_id)
  )
);

-- Reuse the session-checked membership set with its consent, enrollment,
-- account-state and deletion checks. Keep the same assignment-level RLS.
alter policy staff_submission_read on public.submissions using (
  (assignment_id, student_id) in (
    select a.id, member.student_id
    from private.visible_learning_members() member
    join public.assignments a on a.classroom_id = member.classroom_id
  )
);

-- During normal operation there is no recovery hold or denial to look up.
-- Evaluate that condition once per statement. If either exists, use the
-- existing restrictive check with the exact same student and assignment.
create function private.submission_recovery_clear() returns boolean
language sql stable security definer set search_path = '' as $$
  select not exists (select 1 from private.recovery_state where held)
    and not exists (select 1 from private.recovery_denials);
$$;
revoke all on function private.submission_recovery_clear() from public,anon,service_role;
grant execute on function private.submission_recovery_clear() to authenticated;

alter policy recovery_guard on public.submissions using (
  (select private.submission_recovery_clear()) or private.recovery_row_allowed(
    student_id, (select a.classroom_id from public.assignments a where a.id = submissions.assignment_id)
  )
) with check (
  (select private.submission_recovery_clear()) or private.recovery_row_allowed(
    student_id, (select a.classroom_id from public.assignments a where a.id = submissions.assignment_id)
  )
);
