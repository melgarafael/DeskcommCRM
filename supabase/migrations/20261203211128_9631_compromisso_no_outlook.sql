-- manifest: **O compromisso marcado no CRM vai para a agenda do Outlook e volta (#1754, entrega 1).** `calendar_connection_calendars` ganha `outlook_editable`, `outlook_destination` e `outlook_destination_since`; tabela nova `calendar_appointment_outlook` (vínculo compromisso x evento, leitura por membro, escrita só de service_role); view `calendar_outlook_push_queue` (a fila); funções `fn_microsoft_set_destination` e `fn_microsoft_appointment_apply` (service_role), a segunda aplicando a mudança vinda do Outlook pelo mesmo núcleo que a do Google; `fn_microsoft_calendar_save` deixa de espelhar como ocupação o evento que o próprio CRM criou; gatilhos que devolvem o vínculo à fila quando o compromisso ou o e-mail e o nome do contato mudam. Aditiva, sem backfill: sem agenda de destino escolhida, nada muda. Espelho no apêndice do `supabase/baseline.sql`.

alter table public.calendar_connection_calendars
  add column if not exists outlook_editable boolean not null default false,
  add column if not exists outlook_destination boolean not null default false,
  add column if not exists outlook_destination_since timestamptz;

-- Alvo da chave composta abaixo (`id` já é único: não há dado a corrigir antes).
create unique index if not exists calendar_connections_org_id_key
  on public.calendar_connections (organization_id, id);

create table if not exists public.calendar_appointment_outlook (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  appointment_id uuid not null,
  connection_id uuid not null,
  external_calendar_id text not null,
  -- Vai no pedido de criação: repetir depois de resposta perdida não duplica.
  transaction_id uuid not null default gen_random_uuid(),
  event_id text,
  ical_uid text,
  base_starts_at timestamptz,
  base_ends_at timestamptz,
  base_text_hash text,
  base_guest_hash text,
  state text not null default 'pending',
  -- Só horários e o motivo: nenhum texto do evento.
  conflict_details jsonb,
  -- Escolha da pessoa diante do conflito, consumida na rodada seguinte.
  resolution text,
  last_error text,
  next_attempt_at timestamptz not null default now(),
  claim_until timestamptz,
  synced_at timestamptz,
  -- `updated_at` do compromisso no último acerto. Diferente do atual = há mudança
  -- no CRM esperando, e ela passa à frente da releitura.
  appointment_seen_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (organization_id, appointment_id),
  -- Compostas: o vínculo não liga compromisso de uma organização à conta de outra.
  constraint calendar_appointment_outlook_appointment_fk foreign key (organization_id, appointment_id)
    references public.calendar_appointments(organization_id, id) on delete cascade,
  constraint calendar_appointment_outlook_connection_fk foreign key (organization_id, connection_id)
    references public.calendar_connections(organization_id, id) on delete cascade,
  constraint calendar_appointment_outlook_state_check check (state in ('pending','synced','conflict','removed')),
  constraint calendar_appointment_outlook_resolution_check check (resolution is null or resolution in ('crm','outlook'))
);

create index if not exists calendar_appointment_outlook_fila_idx
  on public.calendar_appointment_outlook (next_attempt_at) where state <> 'removed';
create index if not exists calendar_appointment_outlook_ical_idx
  on public.calendar_appointment_outlook (organization_id, ical_uid) where ical_uid is not null;

alter table public.calendar_appointment_outlook enable row level security;
revoke all on public.calendar_appointment_outlook from public, anon, authenticated;
grant select on public.calendar_appointment_outlook to authenticated;
grant select, insert, update, delete on public.calendar_appointment_outlook to service_role;
drop policy if exists tenant_isolation_calendar_appointment_outlook_all on public.calendar_appointment_outlook;
create policy tenant_isolation_calendar_appointment_outlook_all on public.calendar_appointment_outlook
  for select to authenticated using (organization_id in (select public.fn_user_org_ids()));

drop trigger if exists trg_calendar_appointment_outlook_updated_at on public.calendar_appointment_outlook;
create trigger trg_calendar_appointment_outlook_updated_at
  before update on public.calendar_appointment_outlook
  for each row execute function public.fn_set_updated_at();

-- A fila. Quem ainda não tem vínculo só entra se foi marcado ou alterado DEPOIS
-- de a pessoa escolher a agenda: escolher não dispara convite do que já existia.
-- Quem já tem a agenda do Google como destino fica de fora, para o cliente não
-- receber dois convites. Serviço com vagas e bloqueio de serviço também.
create or replace view public.calendar_outlook_push_queue with (security_invoker=true) as
  select a.organization_id, a.id as appointment_id, c.user_id, c.id as connection_id,
         k.external_calendar_id, coalesce(l.next_attempt_at, a.updated_at) as next_attempt_at,
         -- Duas filas: o que tem mudança a levar (urgente) e a releitura do que
         -- já está em dia. Item com erro espera atrás dos que nunca falharam.
         (l.appointment_id is null or l.appointment_seen_at is distinct from a.updated_at
            or l.resolution is not null) as urgente,
         (l.last_error is not null) as com_erro,
         l.state, l.event_id, l.base_starts_at, l.base_ends_at, l.synced_at
    from public.calendar_appointments a
    left join public.calendar_appointment_outlook l
      on l.organization_id=a.organization_id and l.appointment_id=a.id
    join public.calendar_connections c
      on c.organization_id=a.organization_id and c.provider='microsoft_calendar' and c.status='healthy'
     and c.id = coalesce(l.connection_id, (
       select x.id from public.calendar_connections x
         join public.calendar_connection_calendars d on d.organization_id=x.organization_id and d.connection_id=x.id
        where x.organization_id=a.organization_id and x.user_id=a.owner_user_id
          and x.provider='microsoft_calendar' and x.status='healthy' and d.outlook_destination
        order by x.id limit 1))
    join public.calendar_connection_calendars k
      on k.organization_id=c.organization_id and k.connection_id=c.id and k.available and k.outlook_editable
     and case when l.appointment_id is null then k.outlook_destination
              else k.external_calendar_id=l.external_calendar_id end
    -- Organização parada e quem saiu dela ficam de fora AQUI, antes do limite da
    -- rodada: filtrados depois, ocupariam as vagas para sempre.
    join public.user_organizations m
      on m.organization_id=c.organization_id and m.user_id=c.user_id and m.revoked_at is null
   where public.fn_org_operante(a.organization_id)
     and a.authority='local' and a.service_occurrence_id is null and not a.service_block
     and a.ends_at > now() - interval '1 day'
     and not exists(select 1 from public.contacts p where p.organization_id=a.organization_id and p.id=a.contact_id and p.is_anonymized)
     and case when l.appointment_id is null then
           a.status in ('pending','confirmed') and a.updated_at >= k.outlook_destination_since
           and not exists(select 1 from public.calendar_connections g
             join public.calendar_connection_calendars gk on gk.organization_id=g.organization_id and gk.connection_id=g.id
            where g.organization_id=a.organization_id and g.user_id=a.owner_user_id
              and g.provider='google_calendar' and g.status<>'disconnected' and gk.is_destination)
         else l.state<>'removed' and a.status in ('pending','confirmed','cancelled') end;
revoke all on public.calendar_outlook_push_queue from public, anon, authenticated;
grant select on public.calendar_outlook_push_queue to service_role;

-- O compromisso mudou: o vínculo volta à frente da fila. Nenhum HTTP aqui.
create or replace function public.fn_outlook_appointment_changed()
returns trigger language plpgsql security definer set search_path=public as $$
begin
  update public.calendar_appointment_outlook set next_attempt_at=now()
   where organization_id=new.organization_id and appointment_id=new.id and state<>'removed';
  return new;
end $$;
revoke execute on function public.fn_outlook_appointment_changed() from public, anon, authenticated;
drop trigger if exists trg_outlook_appointment_changed on public.calendar_appointments;
create trigger trg_outlook_appointment_changed
  after update of starts_at, ends_at, status, title, description, location_details, meeting_url,
    guest_email, team_guest_user_ids, owner_user_id, contact_id
  on public.calendar_appointments
  for each row execute function public.fn_outlook_appointment_changed();

-- O convite leva o e-mail e o nome do contato: corrigidos na ficha, os
-- compromissos já enviados voltam à frente da fila.
create or replace function public.fn_outlook_contact_changed()
returns trigger language plpgsql security definer set search_path=public as $$
begin
  update public.calendar_appointment_outlook l set next_attempt_at=now(), appointment_seen_at=null
    from public.calendar_appointments a
   where a.organization_id=new.organization_id and a.contact_id=new.id and a.ends_at > now()
     and l.organization_id=a.organization_id and l.appointment_id=a.id and l.state<>'removed';
  return new;
end $$;
revoke execute on function public.fn_outlook_contact_changed() from public, anon, authenticated;
drop trigger if exists trg_outlook_contact_changed on public.contacts;
create trigger trg_outlook_contact_changed
  after update of email, name on public.contacts
  for each row when (old.email is distinct from new.email or old.name is distinct from new.name)
  execute function public.fn_outlook_contact_changed();

-- Uma agenda de destino por pessoa e organização. NULL desliga.
create or replace function public.fn_microsoft_set_destination(p_org uuid, p_user uuid, p_calendar uuid)
returns void language plpgsql security definer set search_path=public as $$
begin
  perform 1 from public.user_organizations where organization_id=p_org and user_id=p_user and revoked_at is null for update;
  if not found then raise exception 'microsoft_calendar_unavailable' using errcode='42501'; end if;
  if p_calendar is not null then
    if not exists(select 1 from public.calendar_connection_calendars k
        join public.calendar_connections c on c.organization_id=k.organization_id and c.id=k.connection_id
       where k.organization_id=p_org and k.id=p_calendar and c.user_id=p_user and c.provider='microsoft_calendar'
         and c.status='healthy' and k.available and k.outlook_editable
         and exists(select 1 from unnest(c.scopes) s where s ~* '(^|/)Calendars\.ReadWrite$')) then
      raise exception 'microsoft_destination_unavailable' using errcode='42501'; end if;
    if exists(select 1 from public.calendar_connections g
        join public.calendar_connection_calendars gk on gk.organization_id=g.organization_id and gk.connection_id=g.id
       where g.organization_id=p_org and g.user_id=p_user and g.provider='google_calendar'
         and g.status<>'disconnected' and gk.is_destination) then
      raise exception 'microsoft_google_destination_exists' using errcode='PT409'; end if;
  end if;
  update public.calendar_connection_calendars k set
      outlook_destination = coalesce(k.id=p_calendar, false),
      outlook_destination_since = case when k.id=p_calendar then coalesce(k.outlook_destination_since, now()) end
    from public.calendar_connections c
   where k.organization_id=p_org and c.organization_id=p_org and k.connection_id=c.id
     and c.user_id=p_user and c.provider='microsoft_calendar';
end $$;
revoke execute on function public.fn_microsoft_set_destination(uuid,uuid,uuid) from public, anon, authenticated;
grant execute on function public.fn_microsoft_set_destination(uuid,uuid,uuid) to service_role;

-- Remarcação ou cancelamento feito no Outlook. Passa pelo MESMO núcleo que a
-- volta do Google (jornada, follow-up, avisos), e não sobrepõe outro compromisso.
create or replace function public.fn_microsoft_appointment_apply(
  p_org uuid, p_id uuid, p_revision bigint, p_cancel boolean, p_start timestamptz, p_end timestamptz
) returns jsonb language plpgsql security definer set search_path=public as $$
declare a public.calendar_appointments;
begin
  if not exists(select 1 from public.calendar_appointment_outlook
      where organization_id=p_org and appointment_id=p_id and event_id is not null and state<>'removed') then
    raise exception 'microsoft_link_unavailable' using errcode='42501'; end if;
  perform public.fn_calendar_service_lock(p_org);
  select * into a from public.calendar_appointments where organization_id=p_org and id=p_id;
  if a.id is null then raise exception 'appointment_not_found' using errcode='P0002'; end if;
  if a.revision is distinct from p_revision or a.status not in ('pending','confirmed') then
    return jsonb_build_object('stale', true); end if;
  if not p_cancel and (p_end <= p_start or exists(select 1 from public.calendar_appointments o
      where o.organization_id=p_org and o.owner_user_id=a.owner_user_id and o.id<>a.id
        and o.status in ('pending','confirmed') and o.starts_at<p_end and o.ends_at>p_start)) then
    return jsonb_build_object('overlap', true); end if;
  begin
    perform public.fn_appointment_change_core(p_org, p_id, a.revision,
      case when p_cancel then '{"status":"cancelled","cancellation_reason":"Cancelado no Outlook"}'::jsonb
      else jsonb_build_object('starts_at', p_start, 'ends_at', p_end) end,
      true, a.google_base_projection);
  exception when sqlstate 'PT409' then
    return jsonb_build_object('overlap', true);
  end;
  insert into public.crm_lead_activities(organization_id,lead_id,contact_id,type,source_module,source_id,actor_kind,reason,payload)
    select p_org, l.lead_id, a.contact_id,
      case when p_cancel then 'appointment_cancelled' else 'appointment_rescheduled' end,
      'agenda', p_id, 'system',
      case when p_cancel then 'Cancelado no Outlook' else 'Remarcado no Outlook' end,
      jsonb_build_object('origin','outlook','appointment_id',p_id)
      from public.crm_lead_links l
     where l.organization_id=p_org and l.target_id=p_id and l.target_kind='appointment'
     group by l.lead_id;
  return jsonb_build_object('applied', true);
end $$;
revoke execute on function public.fn_microsoft_appointment_apply(uuid,uuid,bigint,boolean,timestamptz,timestamptz) from public, anon, authenticated;
grant execute on function public.fn_microsoft_appointment_apply(uuid,uuid,bigint,boolean,timestamptz,timestamptz) to service_role;

create or replace function public.fn_microsoft_calendar_save(
  p_org uuid, p_calendar uuid, p_items jsonb, p_start timestamptz, p_end timestamptz
) returns integer
language plpgsql security definer set search_path=public as $$
declare c public.calendar_connection_calendars; total integer;
begin
  select k.* into c from public.calendar_connection_calendars k
    join public.calendar_connections x on x.organization_id=k.organization_id and x.id=k.connection_id
    join public.user_organizations m on m.organization_id=x.organization_id and m.user_id=x.user_id and m.revoked_at is null
   where k.organization_id=p_org and k.id=p_calendar and x.provider='microsoft_calendar' and x.status='healthy'
     for update of k;
  -- Desconectou, saiu da empresa ou agenda alheia: nada é gravado.
  if c.id is null then raise exception 'microsoft_calendar_unavailable' using errcode='42501'; end if;
  if p_end <= p_start then raise exception 'microsoft_window_invalid' using errcode='22023'; end if;

  delete from public.calendar_external_events
   where organization_id=p_org and connection_id=c.connection_id and external_calendar_id=c.external_calendar_id;

  insert into public.calendar_external_events(
    organization_id, connection_id, external_calendar_id, external_event_id, starts_at, ends_at,
    is_all_day, status, transparency, ical_uid)
  select distinct on (i->>'external_event_id')
    p_org, c.connection_id, c.external_calendar_id, i->>'external_event_id',
    (i->>'starts_at')::timestamptz, (i->>'ends_at')::timestamptz,
    coalesce((i->>'is_all_day')::boolean,false), i->>'status', i->>'transparency', i->>'ical_uid'
  from jsonb_array_elements(p_items) i
  -- O evento que o CRM criou já ocupa pelo compromisso: espelhado também, ele
  -- ocuparia duas vezes (inclusive na agenda do colega convidado).
  where not exists(select 1 from public.calendar_appointment_outlook l
    where l.organization_id=p_org and l.state<>'removed' and l.ical_uid = i->>'ical_uid')
  order by i->>'external_event_id';
  get diagnostics total = row_count;

  update public.calendar_connection_calendars set
    sync_coverage=jsonb_build_object('generation',gen_random_uuid(),'window_start',p_start,'window_end',p_end,'completed_at',now()),
    last_sync_at=now(), sync_error=null, sync_next_attempt_at=now()+interval '5 minutes'
   where organization_id=p_org and id=p_calendar;
  update public.calendar_connections set last_sync_at=now(), last_sync_error=null
   where organization_id=p_org and id=c.connection_id;
  return total;
end $$;
revoke execute on function public.fn_microsoft_calendar_save(uuid,uuid,jsonb,timestamptz,timestamptz) from public, anon, authenticated;
grant execute on function public.fn_microsoft_calendar_save(uuid,uuid,jsonb,timestamptz,timestamptz) to service_role;

notify pgrst,'reload schema';
