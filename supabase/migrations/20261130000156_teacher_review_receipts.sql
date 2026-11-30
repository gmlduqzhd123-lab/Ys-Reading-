-- Reuse the command's atomic replay journal without exposing other commands,
-- target IDs, or feedback. A failed review never writes a receipt.
create function public.teacher_review_receipt(p_request_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare receipt jsonb;
begin
  if not private.data_session() or not exists (
    select 1 from public.profiles where id = auth.uid() and role = 'teacher'
  ) then
    raise exception 'BF_FORBIDDEN';
  end if;
  select jsonb_build_object('reviewed', r.result->'reviewed', 'recordedAt', r.created_at)
  into receipt
  from private.participation_requests r
  where r.actor_id = auth.uid() and r.request_id = p_request_id
    and r.created_at >= now() - interval '24 hours'
    and r.result = jsonb_build_object('reviewed', r.result->'reviewed')
    and jsonb_typeof(r.result->'reviewed') = 'number';
  return receipt;
end;
$$;
revoke all on function public.teacher_review_receipt(uuid) from public, anon;
grant execute on function public.teacher_review_receipt(uuid) to authenticated;
notify pgrst, 'reload schema';
