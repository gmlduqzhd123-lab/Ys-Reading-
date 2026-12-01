-- The list and Today use the same latest-version and private draft checks.
-- Callers supply the class only. The student is always the current session.
create function private.student_workshop_activity_rows(p_classroom uuid)
returns table (
  id uuid, title text, due_at timestamptz, status text, saved_draft boolean,
  closed boolean, created_at timestamptz, submitted_at timestamptz
) language sql stable security invoker set search_path='' as $$
  with activities as (
    select a.id, a.snapshot->>'title' as title, a.due_at, a.created_at,
           coalesce(w.status,'new') as status, w.created_at as submitted_at,
           (c.term_state='archived' or not a.active or coalesce(a.due_at<=now(),false)) as closed,
           coalesce(w.version,0) as version
    from private.class_activities a
    join public.classrooms c on c.id=a.classroom_id
    left join lateral (
      select w.status,w.created_at,w.version from private.activity_answers w
      where w.activity_id=a.id and w.student_id=auth.uid()
      order by w.version desc limit 1
    ) w on true
    where a.classroom_id=p_classroom
  )
  select a.id,a.title,a.due_at,a.status,
         not a.closed and a.status in ('new','revision_requested') and exists (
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
         ) as saved_draft,a.closed,a.created_at,a.submitted_at
  from activities a
$$;
revoke all on function private.student_workshop_activity_rows(uuid) from public,anon,authenticated,service_role;

create or replace function private.student_workshop_activities(p_classroom uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  if not coalesce(private.is_active_student(p_classroom),false) then
    raise exception 'BF_FORBIDDEN';
  end if;
  return (
    with activities as materialized (
      select * from private.student_workshop_activity_rows(p_classroom)
    )
    select jsonb_build_object(
      'next', coalesce((select jsonb_agg(to_jsonb(n)-'created_at' order by
        (n.status='revision_requested') desc,n.due_at asc nulls last,n.saved_draft desc,n.created_at desc,n.id)
        from (select id,title,due_at,status,saved_draft,created_at from activities
          where not closed and status in ('new','revision_requested')
          order by (status='revision_requested') desc,due_at asc nulls last,saved_draft desc,created_at desc,id limit 3) n),'[]'::jsonb),
      'recent', coalesce((select jsonb_agg(to_jsonb(r)-'submitted_at' order by r.submitted_at desc,r.id)
        from (select id,title,due_at,status,submitted_at from activities
          where (closed or status not in ('new','revision_requested')) and submitted_at is not null
          order by submitted_at desc,id limit 3) r),'[]'::jsonb)
    )
  );
end;
$$;

create function private.student_workshop_activity_page(
  p_classroom uuid,p_page integer,p_status text,p_q text
) returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  if not coalesce(private.is_active_student(p_classroom),false) then
    raise exception 'BF_FORBIDDEN';
  end if;
  if p_page is null or p_page not between 1 and 10000 or p_status is null
    or p_status not in ('all','draft','revision_requested','new','submitted','completed','active','closed')
    or p_q is null or length(p_q)>100 then
    raise exception 'BF_INVALID_INPUT';
  end if;
  return (
    with matched as materialized (
      select * from private.student_workshop_activity_rows(p_classroom) a
      where position(lower(btrim(p_q)) in lower(a.title))>0
        and case p_status
          when 'draft' then a.saved_draft
          when 'revision_requested' then a.status='revision_requested' and not a.closed
          when 'new' then a.status='new' and not a.closed and not a.saved_draft
          when 'submitted' then a.status='submitted'
          when 'completed' then a.status='completed'
          when 'active' then not a.closed
          when 'closed' then a.closed
          else true
        end
    ), page as (
      select id,title,due_at,status,saved_draft,closed,created_at from matched
      order by created_at desc,id limit 30 offset (p_page-1)*30
    )
    select jsonb_build_object(
      'items',coalesce((select jsonb_agg(to_jsonb(p)-'created_at' order by p.created_at desc,p.id) from page p),'[]'::jsonb),
      'total',(select count(*) from matched),'page',p_page,'size',30
    )
  );
end;
$$;
revoke all on function private.student_workshop_activity_page(uuid,integer,text,text) from public,anon,authenticated,service_role;
grant execute on function private.student_workshop_activity_page(uuid,integer,text,text) to authenticated;

create function public.student_workshop_activity_page(
  p_classroom uuid,p_page integer,p_status text,p_q text
) returns jsonb language sql stable security invoker set search_path='' as $$
  select private.student_workshop_activity_page(p_classroom,p_page,p_status,p_q)
$$;
revoke all on function public.student_workshop_activity_page(uuid,integer,text,text) from public,anon,authenticated,service_role;
grant execute on function public.student_workshop_activity_page(uuid,integer,text,text) to authenticated;

-- The student workshop uses the focused detail route for full activity and
-- answer snapshots. Its overview still shows the learner's own paper records.
create function private.student_workshop_context(p_classroom uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=auth.uid();
begin
  if not coalesce(private.is_active_student(p_classroom),false) then
    raise exception 'BF_FORBIDDEN';
  end if;
  return jsonb_build_object(
    'classroom',(select jsonb_build_object(
      'id',c.id,'name',c.name,'archived',c.term_state='archived',
      'owner',false,'canReview',false,'simple',c.simple_student_view,'guidance',c.reading_guidance
    ) from public.classrooms c where c.id=p_classroom),
    'mode',coalesce((select mode from private.reading_options where classroom_id=p_classroom),'thought'),
    'optionsRevision',coalesce((select revision from private.reading_options where classroom_id=p_classroom),0),
    'books',coalesce((select jsonb_agg(book order by created_at desc) from (
      select * from (
        select distinct on (book->>'title',book->>'author') book,created_at
        from public.reading_logs where classroom_id=p_classroom and student_id=actor
        order by book->>'title',book->>'author',created_at desc
      ) recent order by created_at desc limit 10
    ) books),'[]'::jsonb),
    'papers',coalesce((select jsonb_agg(to_jsonb(p) order by p.created_at desc,p.activity_id) from (
      select k.activity_id,k.student_id,u.display_name as student_name,
             a.snapshot->>'title' as title,k.note,k.created_at
      from private.paper_activity_checks k
      join private.class_activities a on a.id=k.activity_id
      join public.profiles u on u.id=k.student_id
      where k.student_id=actor and a.classroom_id=p_classroom
        and u.account_active and u.consent_status='verified' and not u.must_change_password
      order by k.created_at desc,k.activity_id limit 100
    ) p),'[]'::jsonb),
    'activityTotal',(select count(*) from private.class_activities where classroom_id=p_classroom),
    'today','[]'::jsonb,
    'counts',coalesce((select jsonb_object_agg(kind,n) from (
      select kind,count(*) n from public.activity_events where student_id=actor and classroom_id=p_classroom group by kind
    ) counts),'{}'::jsonb),
    'collection',coalesce((select jsonb_agg(code) from private.forest_collection where student_id=actor and classroom_id=p_classroom),'[]'::jsonb),
    'rhythm',coalesce((select jsonb_build_object('target',target,'revision',revision)
      from private.reading_rhythms where student_id=actor and classroom_id=p_classroom),'{"target":3,"revision":0}'::jsonb),
    'days',coalesce((select jsonb_agg(active_day order by active_day) from (
      select distinct active_day from (
        select (created_at at time zone 'Asia/Seoul')::date as active_day
        from public.reading_logs where student_id=actor and classroom_id=p_classroom
        union
        select (s.created_at at time zone 'Asia/Seoul')::date
        from public.submissions s join public.assignments a on a.id=s.assignment_id
        where s.student_id=actor and a.classroom_id=p_classroom
        union
        select (w.created_at at time zone 'Asia/Seoul')::date
        from private.activity_answers w join private.class_activities a on a.id=w.activity_id
        where w.student_id=actor and a.classroom_id=p_classroom
      ) days where active_day >= (now() at time zone 'Asia/Seoul')::date-27
    ) recent_days),'[]'::jsonb),
    'libraryTotal',(select count(*) from private.class_library where classroom_id=p_classroom)
  );
end;
$$;
revoke all on function private.student_workshop_context(uuid) from public,anon,authenticated,service_role;
grant execute on function private.student_workshop_context(uuid) to authenticated;

create function public.student_workshop_context(p_classroom uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
  select private.student_workshop_context(p_classroom)
$$;
revoke all on function public.student_workshop_context(uuid) from public,anon,authenticated,service_role;
grant execute on function public.student_workshop_context(uuid) to authenticated;
