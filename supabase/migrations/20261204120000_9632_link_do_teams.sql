-- manifest: **Novo local de atendimento "Microsoft Teams" (#1754, entrega 2).** `calendar_event_types` e `calendar_appointments` passam a aceitar `location_kind = 'microsoft_teams'`, e `fn_meet_stamp` deixa de apagar o link desse local (só o Meet nasce pendente). Sem efeito para quem não usa o local novo.

alter table public.calendar_event_types drop constraint if exists calendar_event_types_location_kind_check;
alter table public.calendar_event_types add constraint calendar_event_types_location_kind_check
  check (location_kind in ('in_person','phone','whatsapp','video_link','google_meet','microsoft_teams'));
alter table public.calendar_appointments drop constraint if exists calendar_appointments_location_kind_check;
alter table public.calendar_appointments add constraint calendar_appointments_location_kind_check
  check (location_kind in ('in_person','phone','whatsapp','video_link','google_meet','microsoft_teams'));

-- O gatilho do Meet zerava o estado do link de todo local que não fosse o Meet.
-- O Teams guarda o link nas mesmas colunas (`meeting_state`, `meeting_url`), então
-- passa a ser poupado; só o Meet nasce `pending` (o link do Teams nasce quando o
-- compromisso chega ao Outlook). Cancelar ou anonimizar continua apagando o link.
create or replace function public.fn_meet_stamp()
returns trigger language plpgsql set search_path=public as $$
declare redacted boolean; j public.job_queue; b jsonb;
begin
 if current_user in ('authenticated','anon') then
  if tg_op='INSERT' then
   if new.meeting_delivery<>'{"state":"none"}'::jsonb or new.meeting_request_id is not null or new.meeting_url is not null or new.meeting_state<>'not_requested' or new.meeting_requested_at is not null or new.meeting_received_at is not null or new.meeting_ready_at is not null or new.meeting_attempts<>0 or new.meeting_last_error is not null or new.meeting_next_attempt_at is not null or new.meeting_delivery_job_id is not null then raise exception 'meet_metadata_private' using errcode='42501';end if;
  elsif row(new.meeting_state,new.meeting_request_id,new.meeting_requested_at,new.meeting_received_at,new.meeting_ready_at,new.meeting_attempts,new.meeting_last_error,new.meeting_next_attempt_at,new.meeting_delivery,new.meeting_delivery_job_id,new.meeting_url)
   is distinct from row(old.meeting_state,old.meeting_request_id,old.meeting_requested_at,old.meeting_received_at,old.meeting_ready_at,old.meeting_attempts,old.meeting_last_error,old.meeting_next_attempt_at,old.meeting_delivery,old.meeting_delivery_job_id,old.meeting_url) then
   raise exception 'meet_metadata_private' using errcode='42501';
  end if;
 end if;
 select is_anonymized into redacted from public.contacts where id=new.contact_id and organization_id=new.organization_id;
 if (redacted or new.status='cancelled' or new.location_kind not in ('google_meet','microsoft_teams')) and (new.location_kind in ('google_meet','microsoft_teams') or new.meeting_state<>'not_requested') then
  if new.location_kind in ('google_meet','microsoft_teams') or new.meeting_state<>'not_requested' or new.meeting_requested_at is not null or new.meeting_received_at is not null or new.meeting_ready_at is not null or new.meeting_attempts<>0 or new.meeting_last_error is not null or new.meeting_next_attempt_at is not null or new.meeting_delivery_job_id is not null then new.meeting_state:='cancelled';end if;
  new.meeting_request_id:=null;new.meeting_url:=null;new.meeting_last_error:=null;new.meeting_next_attempt_at:=null;
  new.meeting_delivery:=jsonb_build_object('state',case when redacted then 'blocked' else 'stale' end);
 elsif new.location_kind='google_meet' and new.meeting_state='not_requested' then
  new.meeting_state:='pending';new.meeting_request_id:=gen_random_uuid();new.meeting_next_attempt_at:=now();
 end if;
 if tg_op='INSERT' and new.meeting_delivery ? 'booking_claim' then
  perform public.fn_service_lock(new.organization_id,new.contact_id);
  select * into j from public.job_queue where organization_id=new.organization_id and id=(new.meeting_delivery->>'source_operation_id')::uuid for update;
  b:=new.meeting_delivery->'service_boundary';
  if j.contact_id is distinct from new.contact_id or j.status is distinct from 'running' or j.kind not in ('inbound_turn','followup_turn','case_reply_turn','operator_turn')
   or j.locked_by is distinct from new.meeting_delivery->'booking_claim'->>'worker_id' or j.locked_at is distinct from (new.meeting_delivery->'booking_claim'->>'acquired_at')::timestamptz
   or j.payload->'service_boundary' is distinct from b or not public.fn_meet_boundary_current(b) or b->>'conversation_id' is distinct from new.conversation_id::text then
   raise exception 'meet_booking_stale' using errcode='PT409';end if;
  if new.meeting_delivery->'authorized_by'->>'kind' is distinct from 'ai_agent' then raise exception 'meet_booking_origin_invalid' using errcode='42501';end if;
  new.meeting_delivery:=new.meeting_delivery-'booking_claim';
 end if;
 if new.meeting_delivery ? 'generation' and (tg_op='INSERT' or new.meeting_delivery->>'generation' is distinct from old.meeting_delivery->>'generation') then
  new.meeting_delivery:=new.meeting_delivery||jsonb_build_object('channel_session_id',(select channel_session_id from public.conversations where organization_id=new.organization_id and contact_id=new.contact_id and id::text=new.meeting_delivery->'service_boundary'->>'conversation_id'));
 end if;
 if new.meeting_state='pending' and new.meeting_next_attempt_at is not null then new.google_next_attempt_at:=least(new.google_next_attempt_at,new.meeting_next_attempt_at);end if;
 return new;
end;$$;
revoke all on function public.fn_meet_stamp() from public,anon,authenticated;
