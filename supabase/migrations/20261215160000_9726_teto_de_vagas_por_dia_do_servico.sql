-- manifest: **O teto de vagas por dia do serviço, a cota do convênio (#5369), passa a ser contado no banco — dentro de `fn_calendar_service_check`.** A capacidade da agenda é por HORÁRIO (1 no individual, o limite da turma ou do horário no coletivo): clínica com cota de convênio menor do que a capacidade do profissional não tinha como dizer isso ao sistema, e o agente de IA oferecia toda vaga publicada. Uma coluna nullable em `calendar_event_types`, `teto_de_vagas_por_dia` (1..100000; NULL = sem teto, o padrão de quem só atualiza), e a conta no `check`: quantos agendamentos `pending`/`confirmed` do serviço já existem no DIA LOCAL dele (`service_timezone`), fora o próprio `p_ignore` (remarcar não gasta uma segunda vaga) e fora `service_block`. Atingido o teto, o `check` devolve `available:false` com `reason = 'teto_de_vagas_por_dia'` (mais `occupied` e `capacity_limit`). Como a prévia (`fn_calendar_service_preview`) e a gravação (`fn_calendar_service_book`, sob `fn_calendar_service_lock`) chamam o mesmo `check`, tela, agente e API leem a mesma cota e a corrida fica sob a trava da organização — sem régua em TypeScript. `fn_calendar_service_read` devolve a coluna e `fn_calendar_service_configure` a grava (com `service_teto_invalid` fora de 1..100000); os dois corpos derivam da versão da 9706 (#5889), que preserva a ordem de preferência dos profissionais (`position`). Gate: `tests/invariants/teto-de-vagas-por-dia.test.ts`. Refs #5369.

-- Teto de vagas por dia do serviço (issue #5369) — cota do convênio.
--
-- Clínica que atende convênio tem uma cota DIÁRIA menor do que a capacidade do
-- profissional: 20 atendimentos no dia, no máximo 8 de convênio. O contorno de
-- abrir dois serviços ("Consulta particular" e "Consulta convênio") já impede o
-- duplo agendamento — `fn_calendar_service_person_available` recusa o horário
-- pelo profissional, sem olhar o serviço —, mas o teto existia só pela
-- quantidade de horários publicados, e o agente de IA oferecia todos.
--
-- Aqui a cota vira COLUNA do serviço: NULL = sem teto (é o padrão, e quem só
-- atualiza não muda de comportamento), 1..100000 = vagas por DIA local do
-- serviço. A conta é do serviço: o particular, que é outro serviço, fica fora
-- dela por construção.
--
-- A conta mora em `fn_calendar_service_check` — o ponto que a prévia
-- (`fn_calendar_service_preview`) e a gravação (`fn_calendar_service_book`,
-- sob `fn_calendar_service_lock`) compartilham. Um só ponto cobre tela, agente
-- e API, a janela pedida não muda a conta (o dia é o dia LOCAL do serviço) e a
-- reserva concorrente fica sob a trava da organização. A vaga que passa do
-- teto volta com `reason = 'teto_de_vagas_por_dia'`.
--
-- Os corpos de `fn_calendar_service_read` e `fn_calendar_service_configure`
-- derivam da versão da 9706 (#5889): esta migration roda depois dela e não pode
-- desfazer a ordem de preferência dos profissionais (`position`).

alter table public.calendar_event_types
  add column if not exists teto_de_vagas_por_dia integer;

do $$
begin
  if not exists (select 1 from pg_constraint
    where conname = 'calendar_teto_de_vagas_por_dia_valido' and conrelid = 'public.calendar_event_types'::regclass) then
    alter table public.calendar_event_types
      add constraint calendar_teto_de_vagas_por_dia_valido
      check (teto_de_vagas_por_dia is null or teto_de_vagas_por_dia between 1 and 100000);
  end if;
end $$;

create or replace function public.fn_calendar_service_read(p_org uuid,p_type uuid)
returns jsonb language plpgsql stable security definer set search_path=public as $$
declare t public.calendar_event_types; result jsonb;
begin
  if auth.uid() is not null and not public.fn_role_at_least(p_org,'viewer') then raise exception 'service_forbidden' using errcode='42501';end if;
  if auth.uid() is null and current_setting('role',true)='authenticated' then raise exception 'service_forbidden' using errcode='42501';end if;
  select * into t from public.calendar_event_types where organization_id=p_org and id=p_type;
  if not found then return null;end if;
  result:=jsonb_build_object('event_type_id',t.id,'name',t.name,'slug',t.slug,'is_active',t.is_active,
    'service_enabled',t.service_enabled,'booking_mode',t.booking_mode,'service_capacity',t.service_capacity,'teto_de_vagas_por_dia',t.teto_de_vagas_por_dia,'service_timezone',t.service_timezone,
    'duration_minutes',t.duration_minutes,'slot_interval_minutes',t.slot_interval_minutes,'minimum_notice_minutes',t.minimum_notice_minutes,
    'booking_window_days',t.booking_window_days,'buffer_before_minutes',t.buffer_before_minutes,'buffer_after_minutes',t.buffer_after_minutes,
    'requires_confirmation',t.requires_confirmation,'destination_calendar_id',t.destination_calendar_id,'service_revision',t.service_revision,'service_publication_mode',t.service_publication_mode,
    'schedule',coalesce((select jsonb_agg(jsonb_build_object('id',s.id,'weekday',s.weekday,'on_date',s.on_date,'timing_kind',s.timing_kind,
      'start_minute',s.start_minute,'end_minute',s.end_minute,'duration_minutes',s.duration_minutes,'capacity_rule',s.capacity_rule,'capacity_limit',s.capacity_limit)
      order by s.on_date,s.weekday,s.start_minute) from public.calendar_service_schedule s where s.organization_id=p_org and s.event_type_id=p_type),'[]'::jsonb),
    'professionals',coalesce((select jsonb_agg(s.user_id order by s.position nulls last,s.user_id) from public.calendar_service_professionals s where s.organization_id=p_org and s.event_type_id=p_type),'[]'::jsonb),
    -- O recurso vai com o tipo e a área: é o que a tela precisa para separar exigência de lugar reservável.
    'resources',coalesce((select jsonb_agg(jsonb_build_object('resource_id',s.resource_id,'units',s.units,
      'kind',r.kind,'name',r.name,'capacity',r.capacity,'sector',r.sector) order by s.resource_id)
      from public.calendar_service_resources s join public.calendar_resources r on r.organization_id=s.organization_id and r.id=s.resource_id
      where s.organization_id=p_org and s.event_type_id=p_type),'[]'::jsonb),
    'calendar_sources',coalesce((select jsonb_agg(s.calendar_id order by s.calendar_id) from public.calendar_service_calendar_sources s where s.organization_id=p_org and s.event_type_id=p_type),'[]'::jsonb));
  return result;
end $$;
revoke all on function public.fn_calendar_service_read(uuid,uuid) from public,anon;
grant execute on function public.fn_calendar_service_read(uuid,uuid) to authenticated,service_role;

create or replace function public.fn_calendar_service_configure(p_org uuid,p_actor jsonb,p_config jsonb)
returns jsonb language plpgsql security definer set search_path=public as $$
declare t public.calendar_event_types; item jsonb;type_id uuid:=(p_config->>'event_type_id')::uuid; cal uuid;
begin
  perform public.fn_calendar_service_assert_actor(p_org,p_actor,'manager');
  perform public.fn_calendar_service_lock(p_org);
  select * into t from public.calendar_event_types where organization_id=p_org and id=type_id for update;
  if not found then raise exception 'service_not_found' using errcode='P0002';end if;
  if t.service_revision is distinct from (p_config->>'expected_revision')::bigint then raise exception 'service_stale' using errcode='PT409';end if;
  if not exists(select 1 from pg_timezone_names where name=p_config->>'service_timezone') then raise exception 'service_timezone_invalid' using errcode='22023';end if;
  if jsonb_array_length(p_config->'schedule')>256 or jsonb_array_length(p_config->'professionals')>100
    or jsonb_array_length(p_config->'resources')>50 or jsonb_array_length(p_config->'calendar_sources')>100 then raise exception 'service_configuration_too_large' using errcode='22023';end if;
  if p_config->>'booking_mode' not in ('individual','collective_limited','collective_unlimited')
    or (p_config->>'booking_mode'='collective_limited' and not coalesce((p_config->>'service_capacity')::integer between 1 and 100000,false))
    or (coalesce((p_config->>'service_enabled')::boolean,false) and coalesce((p_config->>'is_active')::boolean,t.is_active) and (jsonb_array_length(p_config->'schedule')=0
      or (p_config->>'booking_mode'='individual' and jsonb_array_length(p_config->'professionals')=0)))
    then raise exception 'service_configuration_invalid' using errcode='22023';end if;
  if coalesce(p_config->>'service_publication_mode','none') not in ('none','service','professional')
    or (p_config->>'service_publication_mode'='service' and p_config->>'destination_calendar_id' is null)
    or (p_config->>'service_publication_mode'='professional' and jsonb_array_length(p_config->'professionals')=0)
    then raise exception 'service_publication_invalid' using errcode='22023';end if;
  if (p_config->>'teto_de_vagas_por_dia') is not null
    and not coalesce((p_config->>'teto_de_vagas_por_dia')::integer between 1 and 100000,false)
    then raise exception 'service_teto_invalid' using errcode='22023';end if;
  for item in select value from jsonb_array_elements(p_config->'professionals') loop
    if not exists(select 1 from public.user_organizations where organization_id=p_org and user_id=(item#>>'{}')::uuid and revoked_at is null)
      then raise exception 'service_professional_unavailable' using errcode='42501';end if;
  end loop;
  for item in select value from jsonb_array_elements(p_config->'resources') loop
    if not exists(select 1 from public.calendar_resources where organization_id=p_org and id=(item->>'resource_id')::uuid and is_active
      and (item->>'units')::integer between 1 and capacity) then raise exception 'service_resource_unavailable' using errcode='22023';end if;
  end loop;
  for cal in select (value#>>'{}')::uuid from jsonb_array_elements(p_config->'calendar_sources')
    union select (p_config->>'destination_calendar_id')::uuid where p_config->>'destination_calendar_id' is not null loop
    if not exists(select 1 from public.calendar_connection_calendars k join public.calendar_connections c on c.organization_id=k.organization_id and c.id=k.connection_id
      join public.user_organizations m on m.organization_id=c.organization_id and m.user_id=c.user_id and m.revoked_at is null
      where k.organization_id=p_org and k.id=cal and k.available and c.status='healthy' and k.access_role in ('owner','writer','reader','writerWithoutPrivateAccess')
        and (cal is distinct from (p_config->>'destination_calendar_id')::uuid or k.access_role in ('owner','writer')))
      then raise exception 'service_calendar_unavailable' using errcode='42501';end if;
  end loop;
  delete from public.calendar_service_schedule where organization_id=p_org and event_type_id=type_id;
  delete from public.calendar_service_professionals where organization_id=p_org and event_type_id=type_id;
  delete from public.calendar_service_resources where organization_id=p_org and event_type_id=type_id;
  delete from public.calendar_service_calendar_sources where organization_id=p_org and event_type_id=type_id;
  for item in select value from jsonb_array_elements(p_config->'schedule') loop
    if p_config->>'booking_mode'='individual' and coalesce(item->>'capacity_rule','inherit')<>'inherit' then raise exception 'service_individual_capacity_invalid' using errcode='22023';end if;
    insert into public.calendar_service_schedule(organization_id,event_type_id,weekday,on_date,timing_kind,start_minute,end_minute,duration_minutes,capacity_rule,capacity_limit)
      values(p_org,type_id,(item->>'weekday')::integer,(item->>'on_date')::date,item->>'timing_kind',(item->>'start_minute')::integer,
        (item->>'end_minute')::integer,(item->>'duration_minutes')::integer,coalesce(item->>'capacity_rule','inherit'),(item->>'capacity_limit')::integer);
  end loop;
  -- A ordem do array é a preferência: a posição fica GRAVADA (0 = primeiro),
  -- para o desempate não depender da ordem física nem do UUID (#5889).
  insert into public.calendar_service_professionals(organization_id,event_type_id,user_id,position)
    select p_org,type_id,(item.value#>>'{}')::uuid,(item.ordinality-1)::integer
    from jsonb_array_elements(p_config->'professionals') with ordinality as item(value,ordinality);
  if exists(select 1 from public.calendar_service_schedule a join public.calendar_service_schedule b on b.organization_id=a.organization_id and b.event_type_id=a.event_type_id and a.id<b.id
    where a.organization_id=p_org and a.event_type_id=type_id and ((a.on_date is not null and a.on_date=b.on_date) or (a.on_date is null and b.on_date is null and a.weekday=b.weekday))
      and ((a.timing_kind='fixed' and b.timing_kind='fixed' and a.start_minute=b.start_minute)
        or (a.timing_kind='window' and b.timing_kind='window' and a.start_minute<b.end_minute and b.start_minute<a.end_minute)))
    then raise exception 'schedule_ambiguous' using errcode='22023';end if;
  insert into public.calendar_service_resources select p_org,type_id,(value->>'resource_id')::uuid,(value->>'units')::integer from jsonb_array_elements(p_config->'resources');
  insert into public.calendar_service_calendar_sources select p_org,type_id,(value#>>'{}')::uuid from jsonb_array_elements(p_config->'calendar_sources');
  update public.calendar_event_types set service_enabled=(p_config->>'service_enabled')::boolean,
    is_active=case when (p_config->>'service_enabled')::boolean then coalesce((p_config->>'is_active')::boolean,is_active) else is_active end,booking_mode=p_config->>'booking_mode',
    requires_confirmation=coalesce((p_config->>'requires_confirmation')::boolean,requires_confirmation),
    service_capacity=(p_config->>'service_capacity')::integer,teto_de_vagas_por_dia=case when p_config ? 'teto_de_vagas_por_dia' then (p_config->>'teto_de_vagas_por_dia')::integer else teto_de_vagas_por_dia end,service_timezone=p_config->>'service_timezone',
    destination_calendar_id=case when p_config->>'service_publication_mode'='service' then (p_config->>'destination_calendar_id')::uuid else null end,
    service_publication_mode=coalesce(p_config->>'service_publication_mode','none'),service_revision=service_revision+1,updated_at=now()
    where organization_id=p_org and id=type_id;
  return public.fn_calendar_service_read(p_org,type_id)||jsonb_build_object('existing_reservations_preserved',true,
    'future_reservations',(select count(*) from public.calendar_appointments where organization_id=p_org and event_type_id=type_id and starts_at>now() and status in ('pending','confirmed')));
end $$;
revoke all on function public.fn_calendar_service_configure(uuid,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.fn_calendar_service_configure(uuid,jsonb,jsonb) to service_role;

create or replace function public.fn_calendar_service_check(p_org uuid,p_type uuid,p_start timestamptz,p_owner uuid default null,p_ignore uuid default null,p_now timestamptz default now(),p_space uuid default null,p_party integer default null)
returns jsonb language plpgsql stable security definer set search_path=public as $$
declare t public.calendar_event_types;s public.calendar_service_schedule;local_start timestamp;minute integer;priority_date boolean;priority_fixed boolean;
  rule_count integer;duration integer;end_at timestamptz;start_inflated timestamptz;end_inflated timestamptz;limit_value integer;occupied integer;
  person record;resource record;google jsonb;selected_owner uuid;available_owners uuid[]:='{}';own_occ uuid;held integer;consumed integer;coverage_failed boolean:=false;destination uuid;
  party integer;chosen_space uuid;row_space uuid;row_party integer;space_count integer;space_name text;space_sector text;space_capacity integer;space_occupied integer:=0;
  teto_gasto integer;
begin
  select * into t from public.calendar_event_types where organization_id=p_org and id=p_type;
  if not found then return jsonb_build_object('available',false,'reason','service_not_found');end if;
  if not t.is_active or not t.service_enabled then return jsonb_build_object('available',false,'reason','service_inactive');end if;
  -- Remarcação revalida a MESMA reserva: o lugar e as pessoas dela vêm da linha apagada do cálculo.
  party:=coalesce(p_party,1);chosen_space:=p_space;
  if p_ignore is not null and (p_space is null or p_party is null) then
    select a.service_space_id,a.service_party_size into row_space,row_party
      from public.calendar_appointments a where a.organization_id=p_org and a.id=p_ignore;
    -- Sem linha (ainda inserindo), mantém o que veio: SELECT INTO vazio não zera o pedido.
    if found then
      chosen_space:=coalesce(chosen_space,row_space);
      if p_party is null then party:=coalesce(row_party,1);end if;
    end if;
  end if;
  if party not between 1 and 100000 then return jsonb_build_object('available',false,'reason','party_invalid');end if;
  if t.destination_calendar_id is not null and not exists(select 1 from public.calendar_connection_calendars k
    join public.calendar_connections c on c.organization_id=k.organization_id and c.id=k.connection_id
    join public.user_organizations m on m.organization_id=c.organization_id and m.user_id=c.user_id and m.revoked_at is null
    where k.organization_id=p_org and k.id=t.destination_calendar_id and k.available and c.status='healthy' and k.access_role in ('owner','writer'))
    then return jsonb_build_object('available',false,'reason','publication_unavailable');end if;
  local_start:=p_start at time zone t.service_timezone;minute:=extract(hour from local_start)::int*60+extract(minute from local_start)::int;
  if extract(second from local_start)<>0 then return jsonb_build_object('available',false,'reason','outside_schedule');end if;
  select exists(select 1 from public.calendar_service_schedule where organization_id=p_org and event_type_id=p_type and on_date=local_start::date
    and ((timing_kind='fixed' and start_minute=minute) or (timing_kind='window' and start_minute<=minute and end_minute>minute))) into priority_date;
  select exists(select 1 from public.calendar_service_schedule where organization_id=p_org and event_type_id=p_type
    and case when priority_date then on_date=local_start::date else on_date is null and weekday=extract(dow from local_start)::int end
    and timing_kind='fixed' and start_minute=minute) into priority_fixed;
  select count(*) into rule_count from public.calendar_service_schedule where organization_id=p_org and event_type_id=p_type
    and case when priority_date then on_date=local_start::date else on_date is null and weekday=extract(dow from local_start)::int end
    and case when priority_fixed then timing_kind='fixed' and start_minute=minute else timing_kind='window' and start_minute<=minute and end_minute>minute end;
  if rule_count<>1 then return jsonb_build_object('available',false,'reason',case when rule_count=0 then 'outside_schedule' else 'schedule_ambiguous' end);end if;
  select * into s from public.calendar_service_schedule where organization_id=p_org and event_type_id=p_type
    and case when priority_date then on_date=local_start::date else on_date is null and weekday=extract(dow from local_start)::int end
    and case when priority_fixed then timing_kind='fixed' and start_minute=minute else timing_kind='window' and start_minute<=minute and end_minute>minute end;
  duration:=coalesce(s.duration_minutes,t.duration_minutes);end_at:=p_start+make_interval(mins=>duration);
  if s.timing_kind='window' and (minute+duration>s.end_minute or (minute-s.start_minute)%coalesce(t.slot_interval_minutes,duration)<>0)
    then return jsonb_build_object('available',false,'reason','outside_schedule');end if;
  if p_start<p_now+make_interval(mins=>t.minimum_notice_minutes) or p_start>p_now+make_interval(days=>t.booking_window_days)
    then return jsonb_build_object('available',false,'reason','outside_booking_window');end if;
  start_inflated:=p_start-make_interval(mins=>t.buffer_before_minutes);end_inflated:=end_at+make_interval(mins=>t.buffer_after_minutes);
  google:=public.fn_calendar_service_google_state(p_org,p_type,null,start_inflated,end_inflated);
  if not (google->>'coverage_verified')::boolean then return jsonb_build_object('available',false,'reason','availability_unverified');end if;
  if (google->>'busy')::boolean or exists(select 1 from public.calendar_service_blocks where organization_id=p_org and scope_kind='service'
    and event_type_id=p_type and archived_at is null and starts_at<end_inflated and ends_at>start_inflated)
    then return jsonb_build_object('available',false,'reason','blocked');end if;
  if p_owner is not null and not exists(select 1 from public.calendar_service_professionals where organization_id=p_org and event_type_id=p_type and user_id=p_owner)
    then return jsonb_build_object('available',false,'reason','professional_not_eligible');end if;
  -- #5369: o teto de vagas do DIA é do serviço e do dia LOCAL dele (`service_timezone`).
  -- A conta mora aqui, e não na leitura: a prévia e a gravação (`fn_calendar_service_book`,
  -- sob `fn_calendar_service_lock`) passam as duas por esta função, então tela, agente e API
  -- leem a mesma cota e a corrida fica sob a trava da organização. `p_ignore` sai da conta:
  -- remarcar não gasta uma segunda vaga. O teto nulo é o padrão de quem não usa cota.
  if t.teto_de_vagas_por_dia is not null then
    select count(*) into teto_gasto from public.calendar_appointments a
      where a.organization_id=p_org and a.event_type_id=p_type and a.id is distinct from p_ignore
        and not a.service_block and a.status in ('pending','confirmed')
        and a.starts_at>=(local_start::date::timestamp at time zone t.service_timezone)
        and a.starts_at<((local_start::date+1)::timestamp at time zone t.service_timezone);
    if teto_gasto>=t.teto_de_vagas_por_dia then
      return jsonb_build_object('available',false,'reason','teto_de_vagas_por_dia','occupied',teto_gasto,'capacity_limit',t.teto_de_vagas_por_dia);
    end if;
  end if;
  -- #5889: o desempate é a ORDEM DA CLÍNICA (position), não o UUID. Sem posição,
  -- a linha entra depois e cai na ordem determinística de hoje (user_id).
  for person in select sp.user_id as user_id from public.calendar_service_professionals sp where sp.organization_id=p_org and sp.event_type_id=p_type
    and (p_owner is null or sp.user_id=p_owner) order by sp.position nulls last,sp.user_id loop
    google:=public.fn_calendar_service_google_state(p_org,p_type,person.user_id,start_inflated,end_inflated);
    if not (google->>'coverage_verified')::boolean then coverage_failed:=true;continue;end if;
    if not (google->>'busy')::boolean and public.fn_calendar_service_person_available(p_org,person.user_id,start_inflated,end_inflated,p_ignore,case when t.booking_mode<>'individual' then p_type else null end)
      then available_owners:=array_append(available_owners,person.user_id);end if;
  end loop;
  if (t.booking_mode='individual' or exists(select 1 from public.calendar_service_professionals where organization_id=p_org and event_type_id=p_type))
    and cardinality(available_owners)=0 then return jsonb_build_object('available',false,'reason',case when coverage_failed then 'availability_unverified' else 'professional_unavailable' end);end if;
  selected_owner:=available_owners[1];
  destination:=case when t.service_publication_mode='service' then t.destination_calendar_id else null end;
  if t.service_publication_mode='professional' then
    select k.id into destination from public.calendar_connection_calendars k join public.calendar_connections c on c.organization_id=k.organization_id and c.id=k.connection_id
      where k.organization_id=p_org and c.user_id=selected_owner and k.is_destination and k.available and c.status='healthy' and k.access_role in ('owner','writer');
    if destination is null then return jsonb_build_object('available',false,'reason','publication_unavailable');end if;
  end if;
  -- O lugar é escolhido, não exigido: um recurso 'space' do serviço hospeda UMA reserva por período.
  select count(*) into space_count from public.calendar_service_resources sr
    join public.calendar_resources r on r.organization_id=sr.organization_id and r.id=sr.resource_id
    where sr.organization_id=p_org and sr.event_type_id=p_type and r.kind='space';
  if space_count>0 then
    if chosen_space is null then return jsonb_build_object('available',false,'reason','space_required');end if;
    select r.name,r.sector,r.capacity into space_name,space_sector,space_capacity from public.calendar_resources r
      where r.organization_id=p_org and r.id=chosen_space and r.kind='space' and r.is_active
        and exists(select 1 from public.calendar_service_resources sr where sr.organization_id=p_org and sr.event_type_id=p_type and sr.resource_id=r.id);
    if not found then return jsonb_build_object('available',false,'reason','space_not_eligible','space_id',chosen_space);end if;
    if exists(select 1 from public.calendar_service_blocks b where b.organization_id=p_org and b.scope_kind='resource' and b.resource_id=chosen_space
      and b.archived_at is null and b.starts_at<end_inflated and b.ends_at>start_inflated)
      then return jsonb_build_object('available',false,'reason','space_unavailable','space_id',chosen_space,'space_name',space_name);end if;
    if party>space_capacity then
      return jsonb_build_object('available',false,'reason','party_exceeds_space_capacity','space_id',chosen_space,'space_name',space_name,
        'capacity_limit',space_capacity,'party_size',party);
    end if;
    -- A mesa é uma só: conta reservas de qualquer serviço que ofereça o mesmo lugar, pelo MÁXIMO simultâneo
    -- (a mesma régua da capacidade do serviço, abaixo): reservas em pontas opostas do período não se somam.
    with intervals as (
      select greatest(a.starts_at,p_start) s,least(a.ends_at,end_at) e,a.service_party_size n from public.calendar_appointments a
        where a.organization_id=p_org and a.service_space_id=chosen_space and a.id is distinct from p_ignore
          and not a.service_block and a.status in ('pending','confirmed') and a.starts_at<end_at and a.ends_at>p_start
    ),changes as (select i.s at,i.n delta from intervals i union all select i.e at,-i.n delta from intervals i),totals as (select at,sum(delta) delta from changes group by at),running as (
      select sum(delta) over(order by at rows unbounded preceding) count from totals)
    select coalesce(max(count),0)::integer into space_occupied from running;
    if space_occupied+party>space_capacity then
      return jsonb_build_object('available',false,'reason','space_capacity_reached','space_id',chosen_space,'space_name',space_name,
        'occupied',space_occupied,'capacity_limit',space_capacity,'party_size',party);
    end if;
  elsif chosen_space is not null then
    return jsonb_build_object('available',false,'reason','space_not_eligible','space_id',chosen_space);
  end if;
  -- O máximo simultâneo mede toda a duração, em PESSOAS; consultas disjuntas não se somam como se fossem simultâneas.
  with intervals as (
    select greatest(starts_at,p_start) s,least(ends_at,end_at) e,coalesce(service_party_size,1) n from public.calendar_appointments
      where organization_id=p_org and event_type_id=p_type and id is distinct from p_ignore and not service_block and status in ('pending','confirmed') and starts_at<end_at and ends_at>p_start
  ),changes as (select i.s at,i.n delta from intervals i union all select i.e at,-i.n delta from intervals i),totals as (select at,sum(delta) delta from changes group by at),running as (
    select sum(delta) over(order by at rows unbounded preceding) count from totals)
  select coalesce(max(count),0)::integer into occupied from running;
  limit_value:=case when t.booking_mode='individual' then null when s.capacity_rule='unlimited' then null when s.capacity_rule='limited' then s.capacity_limit
    when t.booking_mode='collective_limited' then t.service_capacity else null end;
  if limit_value is not null and occupied+party>limit_value then return jsonb_build_object('available',false,'reason','capacity_reached','occupied',occupied,'capacity_limit',limit_value,'party_size',party);end if;
  select id into own_occ from public.calendar_service_occurrences where organization_id=p_org and event_type_id=p_type and starts_at=p_start and ends_at=end_at
    and allocation_key=case when t.booking_mode='individual' then selected_owner else '00000000-0000-0000-0000-000000000000'::uuid end;
  -- Só recurso de EXIGÊNCIA consome unidades; lugar é contado em pessoas, acima.
  for resource in select r.id,r.capacity,r.is_active,sr.units from public.calendar_service_resources sr join public.calendar_resources r on r.organization_id=sr.organization_id and r.id=sr.resource_id
    where sr.organization_id=p_org and sr.event_type_id=p_type and r.kind='resource' order by r.id loop
    if not resource.is_active or exists(select 1 from public.calendar_service_blocks where organization_id=p_org and scope_kind='resource' and resource_id=resource.id
      and archived_at is null and starts_at<end_inflated and ends_at>start_inflated) then return jsonb_build_object('available',false,'reason','resource_unavailable');end if;
    select coalesce(max(units),0) into held from public.calendar_service_occurrence_resources where organization_id=p_org and occurrence_id=own_occ and resource_id=resource.id;
    with intervals as (
      select greatest(o.starts_at,start_inflated) s,least(o.ends_at,end_inflated) e,rr.units from public.calendar_service_occurrence_resources rr
        join public.calendar_service_occurrences o on o.organization_id=rr.organization_id and o.id=rr.occurrence_id
        where rr.organization_id=p_org and rr.resource_id=resource.id and rr.occurrence_id is distinct from own_occ
          and o.starts_at<end_inflated and o.ends_at>start_inflated
          and exists(select 1 from public.calendar_appointments a where a.organization_id=p_org and a.service_occurrence_id=o.id and a.id is distinct from p_ignore and a.status in ('pending','confirmed'))
    ),changes as(select i.s at,i.units delta from intervals i union all select i.e,-i.units from intervals i),totals as(select at,sum(delta) delta from changes group by at),running as(
      select sum(delta) over(order by at rows unbounded preceding) count from totals)
    select coalesce(max(count),0)::integer into consumed from running;
    if consumed+greatest(held,resource.units)>resource.capacity then return jsonb_build_object('available',false,'reason','resource_unavailable');end if;
  end loop;
  return jsonb_build_object('available',true,'reason',null,'starts_at',p_start,'ends_at',end_at,'duration_minutes',duration,'time_zone',t.service_timezone,
    'owner_user_id',selected_owner,'available_professionals',cardinality(available_owners),'booking_mode',t.booking_mode,'capacity_rule',s.capacity_rule,
    'capacity_limit',limit_value,'occupied',occupied,'remaining_capacity',case when cardinality(available_owners)>0 then
      case when limit_value is null then cardinality(available_owners) else least(limit_value-occupied,cardinality(available_owners)) end
      when limit_value is null then null else limit_value-occupied end,
    'party_size',party,'space_id',chosen_space,'space_name',space_name,'space_sector',space_sector,'space_capacity',space_capacity,
    'space_occupied',space_occupied,'space_remaining_capacity',case when chosen_space is null then null else space_capacity-space_occupied end,
    'service_revision',t.service_revision,'coverage_verified',true,'destination_calendar_id',destination,'service_publication_mode',t.service_publication_mode,'requires_confirmation',t.requires_confirmation);
end $$;
revoke all on function public.fn_calendar_service_check(uuid,uuid,timestamptz,uuid,uuid,timestamptz,uuid,integer) from public,anon,authenticated;
grant execute on function public.fn_calendar_service_check(uuid,uuid,timestamptz,uuid,uuid,timestamptz,uuid,integer) to service_role;
