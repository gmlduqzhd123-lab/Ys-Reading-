-- Extend the existing signed PC report with the outcome of its fallback execution.
alter table private.delivery_observations add column recovery jsonb;

create or replace function public.delivery_agent_report(p_payload text,p_signature text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare v jsonb;a private.backup_agents;seq bigint;at timestamptz;finished timestamptz;run bigint;fp text;expected bytea;given bytea;difference integer:=0;i integer;timing jsonb;scheduled timestamptz;gap integer; recovery jsonb; requested timestamptz; verified timestamptz; recovery_run bigint;
begin
 if p_payload is null or octet_length(p_payload)>2000 or p_signature is null or p_signature!~'^[a-f0-9]{64}$' then raise exception 'BF_INVALID_INPUT';end if;
 v:=p_payload::jsonb;
 if jsonb_typeof(v) is distinct from 'object' then raise exception 'BF_INVALID_INPUT';end if;
 if (select count(*) from jsonb_object_keys(v - 'schedule' - 'recovery'))<>7 or not(v?&array['version','agent','sequence','checkedAt','runId','notifiedAt','code'])
 or v->'version'<>'3'::jsonb or jsonb_typeof(v->'sequence')<>'number' or jsonb_typeof(v->'checkedAt')<>'string' or jsonb_typeof(v->'agent')<>'string'
 or v->>'code' is null or v->>'code' not in('OK','GITHUB_CHECK_DELAYED','GITHUB_NOTIFY_FAILED','GITHUB_STATUS_UNAVAILABLE','GITHUB_CHECK_RUNNING') then raise exception 'BF_INVALID_INPUT';end if;
 seq:=(v->>'sequence')::bigint;at:=(v->>'checkedAt')::timestamptz;finished:=(v->>'notifiedAt')::timestamptz;run:=(v->>'runId')::bigint;
 if seq not between 1 and 9007199254740991 or (v->>'sequence')::numeric<>seq or at<now()-interval '10 minutes' or at>now()+interval '1 minute'
 or(run is not null and(run not between 1 and 9007199254740991 or jsonb_typeof(v->'runId')<>'number' or (v->>'runId')::numeric<>run))
 or(finished is not null and(finished>now()+interval '1 minute' or jsonb_typeof(v->'notifiedAt')<>'string')) then raise exception 'BF_INVALID_INPUT';end if;
 if v->>'code' in('OK','GITHUB_CHECK_DELAYED') and(run is null or finished is null or(v->>'code'='OK' and finished<now()-interval '60 minutes')) then raise exception 'BF_INVALID_INPUT';end if;
 if v ? 'schedule' then
  timing:=v->'schedule';
  if jsonb_typeof(timing)<>'object' then raise exception 'BF_INVALID_INPUT';end if;
  if not(timing?&array['startedAt','gapMinutes']) or (select count(*) from jsonb_object_keys(timing))<>2
    or jsonb_typeof(timing->'startedAt')<>'string' or jsonb_typeof(timing->'gapMinutes') not in('number','null')
    then raise exception 'BF_INVALID_INPUT';end if;
  scheduled:=(timing->>'startedAt')::timestamptz;
  gap:=(timing->>'gapMinutes')::integer;
  if not isfinite(scheduled) or scheduled<'2020-01-01'::timestamptz or scheduled>at+interval '1 minute'
    or gap not between 0 and 5256000 then raise exception 'BF_INVALID_INPUT';end if;
 end if;
 if v ? 'recovery' then
  recovery:=v->'recovery';
  if jsonb_typeof(recovery) is distinct from 'object' then raise exception 'BF_INVALID_INPUT';end if;
  if (select count(*) from jsonb_object_keys(recovery))<>4
    or not(recovery?&array['phase','requestedAt','checkedAt','runId'])
    or coalesce(recovery->>'phase','') not in('requesting','requested','uncertain','running','confirmed','failed','rejected','authorization_unavailable')
    or jsonb_typeof(recovery->'requestedAt') is distinct from 'string'
    or jsonb_typeof(recovery->'checkedAt') not in('string','null')
    or jsonb_typeof(recovery->'runId') not in('number','null') then raise exception 'BF_INVALID_INPUT';end if;
  requested:=(recovery->>'requestedAt')::timestamptz;
  verified:=(recovery->>'checkedAt')::timestamptz;
  recovery_run:=(recovery->>'runId')::bigint;
  if not isfinite(requested) or requested<'2020-01-01'::timestamptz or requested>at+interval '1 minute'
    or (verified is not null and (not isfinite(verified) or verified<requested-interval '1 minute' or verified>at+interval '1 minute'))
    or (recovery_run is not null and (recovery_run not between 1 and 9007199254740991 or (recovery->>'runId')::numeric<>recovery_run))
    or (recovery->>'phase' in('running','confirmed','failed') and (verified is null or recovery_run is null))
    then raise exception 'BF_INVALID_INPUT';end if;
 end if;
 select * into a from private.backup_agents where id=(v->>'agent')::uuid and active;
 if not found then raise exception 'BF_FORBIDDEN';end if;
 expected:=extensions.hmac(convert_to(p_payload,'UTF8'),a.secret,'sha256');given:=decode(p_signature,'hex');
 for i in 0..31 loop difference:=difference|(get_byte(expected,i)#get_byte(given,i));end loop;
 if difference<>0 then raise exception 'BF_FORBIDDEN';end if;
 perform 1 from private.backup_agents where id=a.id and active and secret=a.secret for update;
 if not found then raise exception 'BF_FORBIDDEN';end if;
 select * into a from private.backup_agents where id=a.id;
 fp:=encode(sha256(convert_to(p_payload,'UTF8')),'hex');
 if seq=a.last_sequence and fp=a.request_digest then return jsonb_build_object('accepted',true,'replayed',true);end if;
 if seq<=a.last_sequence then raise exception 'BF_IDEMPOTENCY_CONFLICT';end if;
 update private.backup_agents set last_sequence=seq,request_digest=fp where id=a.id;
 insert into private.delivery_observations(agent_id,observed_at,run_id,notified_at,code,scheduled_at,schedule_gap_minutes,recovery)
 values(a.id,at,run,finished,v->>'code',scheduled,gap,recovery)
 on conflict(agent_id) do update set observed_at=excluded.observed_at,run_id=excluded.run_id,
   notified_at=excluded.notified_at,code=excluded.code,scheduled_at=excluded.scheduled_at,
   schedule_gap_minutes=excluded.schedule_gap_minutes,
   recovery=coalesce(excluded.recovery,delivery_observations.recovery);
 return jsonb_build_object('accepted',true,'replayed',false);
exception when invalid_text_representation or datetime_field_overflow or numeric_value_out_of_range then raise exception 'BF_INVALID_INPUT';
end $$;
revoke all on function public.delivery_agent_report(text,text) from public;
grant execute on function public.delivery_agent_report(text,text) to anon,authenticated;
create or replace function public.service_delivery_health() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare d private.delivery_observations;code text;
begin
 select r.* into d from private.delivery_observations r join private.backup_agents a on a.id=r.agent_id and a.active order by r.observed_at desc limit 1;
 code:=case when not found then 'DELIVERY_SETUP_PENDING' when d.observed_at<now()-interval '45 minutes' or d.observed_at>now()+interval '1 minute' then 'DELIVERY_MONITOR_STALE'
 when d.code='OK' and d.notified_at<now()-interval '60 minutes' then 'GITHUB_CHECK_DELAYED' else d.code end;
 return jsonb_build_object('configured',d.agent_id is not null,'healthy',code='OK','code',code,'checkedAt',now(),'observedAt',d.observed_at,'notifiedAt',d.notified_at,'runId',d.run_id,
   'recovery',d.recovery,
   'schedule',case when d.scheduled_at is not null then jsonb_build_object('startedAt',d.scheduled_at,
     'gapMinutes',d.schedule_gap_minutes,'elapsedMinutes',greatest(0,floor(extract(epoch from now()-d.scheduled_at)/60))::integer) end);
end $$;
revoke all on function public.service_delivery_health() from public;
grant execute on function public.service_delivery_health() to anon,authenticated;
