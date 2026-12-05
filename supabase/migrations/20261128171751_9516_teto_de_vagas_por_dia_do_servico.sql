-- manifest: **O teto de vagas por dia do serviço, a cota do convênio (#5369).** A capacidade da agenda é por HORÁRIO (1 no individual, o limite da turma ou do horário no coletivo): clínica com cota de convênio menor do que a capacidade do profissional não tinha como dizer isso ao sistema, e o agente de IA oferecia toda vaga publicada. Uma coluna nullable em `calendar_event_types`, `teto_de_vagas_por_dia` (1..100000; NULL = sem teto, o padrão de quem só atualiza), e a régua em `lib/agenda/servicos/teto-de-vagas.ts`, aplicada em `consultarServico` DEPOIS da prévia: a vaga que passa da cota do DIA LOCAL do serviço volta `available:false` com `reason = 'teto_de_vagas_por_dia'`. A conta é por serviço — particular em outro serviço fica fora dela por construção — e `occupied` do dia come a cota antes de qualquer oferta. `fn_calendar_service_read` passa a devolver a coluna e `fn_calendar_service_configure` a grava (com `service_teto_invalid` fora de 1..100000). Gate: `lib/agenda/servicos/teto-de-vagas.test.ts` e `lib/agenda/servicos/consulta.test.ts`. A recusa na gravação fica para continuação (Refs #5369).
-- Teto de vagas por dia do serviço (issue #5369).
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
-- A régua roda na leitura que a tela e o agente consomem
-- (`lib/agenda/servicos/teto-de-vagas.ts`, aplicado em `consultarServico`): a
-- vaga que passa do teto deixa de ser oferecida e a prévia a devolve com
-- `reason = 'teto_de_vagas_por_dia'`. A recusa na GRAVAÇÃO
-- (`fn_calendar_service_book`) fica declarada como fora desta entrega no PR.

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
    'professionals',coalesce((select jsonb_agg(s.user_id order by s.user_id) from public.calendar_service_professionals s where s.organization_id=p_org and s.event_type_id=p_type),'[]'::jsonb),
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
  insert into public.calendar_service_professionals select p_org,type_id,(value#>>'{}')::uuid from jsonb_array_elements(p_config->'professionals');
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
