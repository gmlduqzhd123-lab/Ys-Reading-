-- Use the same delegated review permission as reports without activity evidence.
-- Keep the existing student visibility, archival and source/version checks.
do $$
declare
  definition text := pg_get_functiondef(
    'public.create_classroom_report(uuid,uuid,date,date,uuid[],text,text,integer,uuid,text,text[])'::regprocedure
  );
  original_guard constant text := 'if not private.data_session() or not private.is_teacher(p_classroom) or not private.staff_learning_visible(p_student,p_classroom) or exists(select 1 from public.classrooms where id=p_classroom and term_state=''archived'') then raise exception ''BF_FORBIDDEN'';end if;';
  lock_statement constant text := 'perform 1 from public.classrooms where id=p_classroom for update;';
  review_guard text := replace(original_guard, 'private.is_teacher(p_classroom)', 'private.can_review_class(p_classroom)');
begin
  if position(original_guard in definition) = 0 or position(lock_statement in definition) = 0 then
    raise exception 'Classroom report permission definition did not match';
  end if;
  definition := replace(definition, original_guard, review_guard);
  -- Staff revocation also locks the classroom. Recheck after any wait.
  definition := replace(definition, lock_statement, lock_statement || E'\n  ' || review_guard);
  execute definition;
end $$;
