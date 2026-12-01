-- The request journal and immutable answer together prove an exact submit.
-- The browser does not need to keep an answer payload to look up a receipt.
create function private.workshop_submission_receipt(
  p_classroom uuid, p_activity uuid, p_base_version integer, p_request uuid
) returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  if not private.is_active_student(p_classroom) then
    raise exception 'BF_FORBIDDEN';
  end if;
  if p_request is null or p_activity is null
    or p_base_version is null or p_base_version not between 0 and 2147483646 then
    raise exception 'BF_INVALID_INPUT';
  end if;
  if not exists (select 1 from private.class_activities a
    where a.id=p_activity and a.classroom_id=p_classroom) then
    raise exception 'BF_FORBIDDEN';
  end if;
  return (
    select jsonb_build_object('id',w.id,'version',w.version,'createdAt',w.created_at)
    from private.classroom_tool_requests r
    join private.activity_answers w
      on w.activity_id=p_activity and w.student_id=r.actor_id and w.version=p_base_version+1
    where r.actor_id=auth.uid() and r.classroom_id=p_classroom and r.request_id=p_request
      and r.result->>'id'=w.id::text and r.result->>'version'=w.version::text
      and r.fingerprint=encode(sha256(convert_to('activity_submit'||p_classroom::text||
        jsonb_build_object('id',w.activity_id,'version',p_base_version,'answers',w.answers)::text,'UTF8')),'hex')
  );
end;
$$;
revoke all on function private.workshop_submission_receipt(uuid,uuid,integer,uuid) from public,anon,authenticated,service_role;
grant execute on function private.workshop_submission_receipt(uuid,uuid,integer,uuid) to authenticated;

create function public.workshop_submission_receipt(
  p_classroom uuid, p_activity uuid, p_base_version integer, p_request uuid
) returns jsonb language sql stable security invoker set search_path='' as $$
  select private.workshop_submission_receipt(p_classroom,p_activity,p_base_version,p_request)
$$;
revoke all on function public.workshop_submission_receipt(uuid,uuid,integer,uuid) from public,anon,authenticated,service_role;
grant execute on function public.workshop_submission_receipt(uuid,uuid,integer,uuid) to authenticated;

-- Only indicate whether a draft is present for the caller's current version.
-- The draft's answers remain in the existing private draft read path.
create or replace function private.student_workshop_activities(p_classroom uuid)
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
               and (w.status is null or w.status='revision_requested') as actionable,
             coalesce(w.version,0) as version
      from private.class_activities a
      left join lateral (
        select w.status,w.created_at,w.version from private.activity_answers w
        where w.activity_id=a.id and w.student_id=auth.uid()
        order by w.version desc limit 1
      ) w on true
      where a.classroom_id=p_classroom
    ),
    pending as (
      select a.id,a.title,a.due_at,a.status,a.created_at,exists (
        select 1 from private.classroom_work_drafts d
        where d.owner_id=auth.uid() and d.classroom_id=p_classroom and d.scope='answer'
          and d.context=jsonb_build_object('classroom',p_classroom,'activity',a.id,'version',a.version)
          and d.updated_at>=now()-interval '7 days'
          and exists (
            select 1 from jsonb_each(case when jsonb_typeof(d.payload->'answers')='object'
              then d.payload->'answers' else '{}'::jsonb end) answer
            where jsonb_typeof(answer.value)='number'
              or (jsonb_typeof(answer.value)='string' and (answer.value#>>'{}') ~ '[^[:space:]]')
          )
      ) as saved_draft
      from activities a where a.actionable
    )
    select jsonb_build_object(
      'next', coalesce((select jsonb_agg(to_jsonb(n)-'created_at' order by
        (n.status='revision_requested') desc,n.due_at asc nulls last,n.saved_draft desc,n.created_at desc,n.id)
        from (select * from pending
          order by (status='revision_requested') desc,due_at asc nulls last,saved_draft desc,created_at desc,id limit 3) n),'[]'::jsonb),
      'recent', coalesce((select jsonb_agg(to_jsonb(r)-'submitted_at' order by r.submitted_at desc,r.id)
        from (select id,title,due_at,status,submitted_at from activities where not actionable and submitted_at is not null
          order by submitted_at desc,id limit 3) r),'[]'::jsonb)
    )
  );
end;
$$;
