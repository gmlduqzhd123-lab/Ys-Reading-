-- Resolve only the records explicitly selected in a saved review draft.
create function public.review_draft_targets(p_classroom uuid, p_kind text, p_ids uuid[])
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare result jsonb;
begin
  if not private.data_session() or not exists (
    select 1 from public.profiles where id = auth.uid() and role = 'teacher'
  ) or (p_classroom is not null and not private.can_review_class(p_classroom)) then
    raise exception 'BF_FORBIDDEN';
  end if;
  if p_kind is null or p_kind not in ('reading', 'writing')
    or p_ids is null or cardinality(p_ids) not between 1 and 20
    or array_position(p_ids, null) is not null then
    raise exception 'BF_INVALID_INPUT';
  end if;

  with requested as materialized (
    select id, min(position) position from unnest(p_ids) with ordinality as q(id, position) group by id
  ), candidates as (
    select 'reading'::text kind,r.id,r.classroom_id,r.student_id,p.display_name student_name,
      coalesce(r.book->>'title','') title,0 version,r.created_at,null::text mission_title,
      case when r.verified_at is not null then 'processed'
           when r.status = 'completed' then 'pending' else 'unavailable' end disposition
    from requested q join public.reading_logs r on r.id=q.id
    join public.classrooms c on c.id=r.classroom_id and c.term_state='open'
    join public.profiles p on p.id=r.student_id
    where p_kind='reading' and (p_classroom is null or p_classroom=c.id)
      and private.can_review_class(c.id) and private.staff_learning_visible(r.student_id,c.id)
    union all
    select 'writing',s.id,a.classroom_id,s.student_id,p.display_name,s.title,s.version,s.created_at,
      a.mission_snapshot->>'title',
      case when exists (
             select 1 from public.submissions later
             where later.assignment_id=s.assignment_id and later.student_id=s.student_id and later.version>s.version
           ) then 'superseded'
           when s.status in ('completed','revision_requested') then 'processed'
           when s.status='submitted' then 'pending' else 'unavailable' end
    from requested q join public.submissions s on s.id=q.id
    join public.assignments a on a.id=s.assignment_id
    join public.classrooms c on c.id=a.classroom_id and c.term_state='open'
    join public.profiles p on p.id=s.student_id
    where p_kind='writing' and (p_classroom is null or p_classroom=c.id)
      and private.can_review_class(c.id) and private.staff_learning_visible(s.student_id,c.id)
  )
  select jsonb_agg(
    jsonb_build_object('id',q.id,'state',coalesce(c.disposition,'unavailable'))
    || case when c.disposition='pending'
       then jsonb_build_object('row',to_jsonb(c)-'disposition') else '{}'::jsonb end
    order by q.position
  ) into result
  from requested q left join candidates c on c.id=q.id;
  return result;
end $$;

revoke all on function public.review_draft_targets(uuid,text,uuid[]) from public,anon,service_role;
grant execute on function public.review_draft_targets(uuid,text,uuid[]) to authenticated;
