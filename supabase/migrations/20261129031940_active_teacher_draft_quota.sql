create or replace function public.teacher_work_draft(
  p_action text,
  p_scope text,
  p_context jsonb,
  p_payload jsonb default null,
  p_revision integer default 0,
  p_request uuid default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  old private.teacher_work_drafts;
  fp text;
  rev integer;
begin
  if p_action is null or p_action not in ('get','save','discard')
    or p_scope is null or p_scope not in ('review','report','settings')
    or jsonb_typeof(p_context) is distinct from 'object'
    or octet_length(p_context::text) > 1000
    or not private.teacher_work_access(p_scope, p_context, null)
  then raise exception 'BF_FORBIDDEN'; end if;

  perform pg_advisory_xact_lock(hashtextextended('teacher-draft:' || auth.uid()::text, 0));
  delete from private.teacher_work_drafts
    where owner_id = auth.uid() and updated_at < now() - interval '7 days';
  select * into old from private.teacher_work_drafts
    where owner_id = auth.uid() and scope = p_scope and context = p_context for update;

  if p_action = 'get' then
    if old.payload is not null and not private.teacher_work_access(p_scope, p_context, old.payload)
    then raise exception 'BF_FORBIDDEN'; end if;
    return jsonb_build_object('revision', coalesce(old.revision, 0), 'payload', old.payload, 'updatedAt', old.updated_at);
  end if;

  if p_request is null or p_revision is null or p_revision < 0
  then raise exception 'BF_INVALID_INPUT'; end if;
  if p_action = 'save' and (
    jsonb_typeof(p_payload) is distinct from 'object' or octet_length(p_payload::text) > 12000
    or not private.teacher_work_access(p_scope, p_context, p_payload)
  ) then raise exception 'BF_FORBIDDEN'; end if;

  fp := md5(jsonb_build_array(p_action, p_payload)::text);
  if old.request_id = p_request then
    if old.fingerprint <> fp then raise exception 'BF_IDEMPOTENCY_CONFLICT'; end if;
    return jsonb_build_object('revision', old.revision);
  end if;
  if coalesce(old.revision, 0) <> p_revision then raise exception 'BF_STALE_REVISION'; end if;

  -- Discarded rows still reject stale edits but consume no active draft slot.
  if p_action = 'save' and old.payload is null and (
    select count(*) from private.teacher_work_drafts where owner_id = auth.uid() and payload is not null
  ) >= 100 then raise exception 'BF_DRAFT_QUOTA'; end if;

  rev := p_revision + 1;
  insert into private.teacher_work_drafts(owner_id, scope, context, payload, revision, request_id, fingerprint, updated_at)
    values (auth.uid(), p_scope, p_context, case when p_action = 'save' then p_payload else null end, rev, p_request, fp, now())
    on conflict(owner_id, scope, context) do update
    set payload = excluded.payload, revision = excluded.revision, request_id = excluded.request_id,
      fingerprint = excluded.fingerprint, updated_at = excluded.updated_at;
  return jsonb_build_object('revision', rev);
end $$;
