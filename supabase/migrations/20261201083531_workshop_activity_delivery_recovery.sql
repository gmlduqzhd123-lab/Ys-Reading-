-- Use the original command fingerprint to distinguish assignment receipts
-- from other workshop writes. Rechecking a result never dispatches a write.
create function private.workshop_assignment_receipt(
  p_classroom uuid, p_request uuid, p_payload jsonb
) returns uuid language plpgsql stable security definer set search_path='' as $$
begin
  if not private.data_session() or not private.is_teacher(p_classroom) then
    raise exception 'BF_FORBIDDEN';
  end if;
  if p_request is null or jsonb_typeof(p_payload) is distinct from 'object'
    or octet_length(p_payload::text) > 500 then
    raise exception 'BF_INVALID_INPUT';
  end if;
  return (
    select (r.result->>'id')::uuid
    from private.classroom_tool_requests r
    where r.actor_id=auth.uid() and r.request_id=p_request and r.classroom_id=p_classroom
      and r.fingerprint=encode(sha256(convert_to('activity_assign'||p_classroom::text||p_payload::text,'UTF8')),'hex')
  );
end;
$$;
revoke all on function private.workshop_assignment_receipt(uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function private.workshop_assignment_receipt(uuid,uuid,jsonb) to authenticated;

create function public.workshop_assignment_receipt(p_classroom uuid, p_request uuid, p_payload jsonb)
returns uuid language sql stable security invoker set search_path='' as $$
  select private.workshop_assignment_receipt(p_classroom,p_request,p_payload)
$$;
revoke all on function public.workshop_assignment_receipt(uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.workshop_assignment_receipt(uuid,uuid,jsonb) to authenticated;

-- Keep the due-date ordering independent of the 30-row activity browser.
-- Project only titles, due times and the caller's own latest status.
create function private.student_workshop_activities(p_classroom uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare archived boolean;
begin
  if not private.is_active_student(p_classroom) then
    raise exception 'BF_FORBIDDEN';
  end if;
  select c.term_state='archived' into archived from public.classrooms c where c.id=p_classroom;
  return (
    with activities as (
      select a.id,a.snapshot->>'title' as title,a.due_at,a.created_at,
             coalesce(w.status,'new') as status,w.created_at as submitted_at,
             not archived and a.active and (a.due_at is null or a.due_at>now())
               and (w.status is null or w.status='revision_requested') as actionable
      from private.class_activities a
      left join lateral (
        select w.status,w.created_at from private.activity_answers w
        where w.activity_id=a.id and w.student_id=auth.uid()
        order by w.version desc limit 1
      ) w on true
      where a.classroom_id=p_classroom
    )
    select jsonb_build_object(
      'next', coalesce((select jsonb_agg(to_jsonb(n)-'created_at' order by
        (n.status='revision_requested') desc,n.due_at asc nulls last,n.created_at desc,n.id)
        from (select id,title,due_at,status,created_at from activities where actionable
          order by (status='revision_requested') desc,due_at asc nulls last,created_at desc,id limit 3) n),'[]'::jsonb),
      'recent', coalesce((select jsonb_agg(to_jsonb(r)-'submitted_at' order by r.submitted_at desc,r.id)
        from (select id,title,due_at,status,submitted_at from activities where not actionable and submitted_at is not null
          order by submitted_at desc,id limit 3) r),'[]'::jsonb)
    )
  );
end;
$$;
revoke all on function private.student_workshop_activities(uuid) from public,anon,authenticated,service_role;
grant execute on function private.student_workshop_activities(uuid) to authenticated;

create function public.student_workshop_activities(p_classroom uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
  select private.student_workshop_activities(p_classroom)
$$;
revoke all on function public.student_workshop_activities(uuid) from public,anon,authenticated,service_role;
grant execute on function public.student_workshop_activities(uuid) to authenticated;
