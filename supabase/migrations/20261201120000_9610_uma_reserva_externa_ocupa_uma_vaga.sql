-- manifest: **Uma reserva externa na agenda Google compartilhada consome UMA vaga, não o serviço inteiro (#5263).** `fn_calendar_service_google_state` passa a devolver a CONTAGEM de eventos opacos simultâneos no intervalo (`busy_count`, mais `service_busy_count` das fontes do serviço e `owner_busy_count` da agenda pessoal do profissional), mantendo `busy` como derivado de contagem maior que zero para quem só lê o booleano; `fn_calendar_service_check` deixa de devolver `blocked` por existência e compara a contagem com as vagas do período — no modo 'individual', as profissionais livres; no 'coletivo', `occupied` somado ao teto do serviço, que não existe em 'coletivo sem limite'. As fontes do SERVIÇO deixam de marcar cada profissional como ocupado: só as agendas pessoais (`counts_for_conflicts` da conexão dele) tiram alguém da lista. Serviço sem agenda Google ligada continua idêntico.
--
-- 9610 — a agenda compartilhada ocupa uma vaga, e o bloqueio só volta quando as vagas acabam.
--
-- ─── O que já existia (medido, não suposto) ─────────────────────────────────
--
-- `fn_calendar_service_google_state` (0716) respondia `busy`: existe evento opaco
-- no intervalo? `fn_calendar_service_check` (última definição na 9224) devolvia
-- `blocked` quando `busy` era verdadeiro — para o serviço E, no laço dos
-- profissionais, para CADA profissional (as fontes do serviço entram na consulta
-- de todo mundo). Numa clínica com duas profissionais, UMA reserva do site às 16h
-- fazia o agente responder "16h ocupado" com profissional e sala livres.
--
-- ─── A decisão ──────────────────────────────────────────────────────────────
--
-- A pergunta certa é QUANTOS eventos opacos são simultâneos, e a resposta
-- concorre com a capacidade que o serviço já declara — nenhuma capacidade nova é
-- inventada aqui:
--
--   * 'individual': as vagas livres são as profissionais livres; cada evento
--     externo simultâneo consome uma. Sobrando vaga, o horário é oferecido;
--     esgotadas, `capacity_reached`.
--   * 'coletivo com capacidade': o evento externo soma em `occupied` como uma
--     reserva de uma pessoa, contra o teto do serviço.
--   * 'coletivo sem limite': não há vaga a consumir, então nada bloqueia (era o
--     mesmo resultado de antes? não: antes o evento bloqueava o serviço inteiro).
--   * sem agenda Google ligada ao serviço: `busy_count` zero, resultado idêntico.
--
-- `busy` fica: é derivado de `busy_count>0`, e chamador que só olha o booleano
-- continua vendo o mesmo fato. O que muda é quem decide — a checagem passou a
-- comparar contagem com vagas em vez de bloquear por existência.
--
-- ─── O que NÃO faz ──────────────────────────────────────────────────────────
--
-- Não cria opção por serviço nem coluna nova; não escolhe qual profissional o
-- evento externo ocupa (a agenda compartilhada não é de uma pessoa) e não mexe em
-- reserva existente. Agenda que seja, ao mesmo tempo, fonte do serviço e agenda
-- pessoal de quem consulta continua bloqueando essa pessoa pelas duas réguas.

-- ─── a contagem, por escopo ─────────────────────────────────────────────────
-- Só devolve ocupação/cobertura, nunca títulos, convidados ou tokens das fontes.
--
-- `busy` continua sendo o booleano que os chamadores antigos leem, agora DERIVADO da contagem. A contagem
-- é o MÁXIMO SIMULTÂNEO de eventos opacos (a mesma régua da capacidade por período da 9224): eventos em
-- pontas opostas do intervalo não se somam. `service_busy_count` olha só as fontes do serviço e
-- `owner_busy_count` só as agendas PESSOAIS do profissional consultado — é o que separa "a agenda
-- compartilhada está ocupada" de "esta pessoa está ocupada".
create or replace function public.fn_calendar_service_google_state(p_org uuid,p_type uuid,p_owner uuid,p_start timestamptz,p_end timestamptz)
returns jsonb language sql stable security definer set search_path=public as $$
  with sources as (
    select k.connection_id,k.external_calendar_id,k.available,k.access_role,k.sync_coverage,k.sync_error,k.last_sync_at,
      c.status connection_status,m.revoked_at,c.user_id connection_owner,m.user_id active_member,
      exists(select 1 from public.calendar_service_calendar_sources s
        where s.organization_id=p_org and s.event_type_id=p_type and s.calendar_id=k.id) as do_servico,
      (p_owner is not null and c.user_id=p_owner and k.counts_for_conflicts) as do_profissional
      from public.calendar_connection_calendars k
      join public.calendar_connections c on c.organization_id=k.organization_id and c.id=k.connection_id
      left join public.user_organizations m on m.organization_id=c.organization_id and m.user_id=c.user_id
      where k.organization_id=p_org and (
        exists(select 1 from public.calendar_service_calendar_sources s where s.organization_id=p_org and s.event_type_id=p_type and s.calendar_id=k.id)
        or (p_owner is not null and c.user_id=p_owner and k.counts_for_conflicts))
  ), ocupados as (
    -- Uma agenda pode ser fonte do serviço E do profissional: o evento conta UMA vez (o id é do evento),
    -- com os dois escopos marcados para cada contagem olhar só o que lhe pertence.
    select e.id,greatest(e.starts_at,p_start) inicio,least(e.ends_at,p_end) fim,
      bool_or(s.do_servico) do_servico,bool_or(s.do_profissional) do_profissional
      from sources s
      join public.calendar_external_events e on e.organization_id=p_org and e.connection_id=s.connection_id and e.external_calendar_id=s.external_calendar_id
      where e.starts_at<p_end and e.ends_at>p_start and e.status<>'cancelled' and e.transparency='opaque'
        and not exists(select 1 from public.calendar_appointments a where a.organization_id=p_org and a.google_connection_id=e.connection_id
          and a.google_calendar_id=e.external_calendar_id and a.google_event_id=e.external_event_id)
      group by e.id
  ), marcas as (
    select 'tudo' escopo,inicio at,1 delta from ocupados
    union all select 'tudo',fim,-1 from ocupados
    union all select 'servico',inicio,1 from ocupados where do_servico
    union all select 'servico',fim,-1 from ocupados where do_servico
    union all select 'profissional',inicio,1 from ocupados where do_profissional
    union all select 'profissional',fim,-1 from ocupados where do_profissional
  ), totais as (
    select escopo,at,sum(delta) delta from marcas group by escopo,at
  ), acumulado as (
    select escopo,sum(delta) over(partition by escopo order by at rows unbounded preceding) n from totais
  ), picos as (
    select escopo,max(n)::integer pico from acumulado group by escopo
  ) select jsonb_build_object('coverage_verified',not exists(select 1 from sources s where s.active_member is null or s.revoked_at is not null
      or not s.available or s.connection_status<>'healthy' or s.access_role not in ('owner','writer','reader','writerWithoutPrivateAccess')
      or s.sync_coverage is null or s.sync_error is not null or s.last_sync_at is null or s.last_sync_at<now()-interval '30 minutes'
      or (s.sync_coverage->>'window_start')::timestamptz>p_start or (s.sync_coverage->>'window_end')::timestamptz<p_end),
    'busy',coalesce((select pico from picos where escopo='tudo'),0)>0,
    'busy_count',coalesce((select pico from picos where escopo='tudo'),0),
    'service_busy_count',coalesce((select pico from picos where escopo='servico'),0),
    'owner_busy_count',coalesce((select pico from picos where escopo='profissional'),0),
    'source_count',(select count(*) from sources));
$$;
revoke all on function public.fn_calendar_service_google_state(uuid,uuid,uuid,timestamptz,timestamptz) from public,anon,authenticated;
grant execute on function public.fn_calendar_service_google_state(uuid,uuid,uuid,timestamptz,timestamptz) to service_role;

-- ─── a checagem: contagem x vagas do período ─────────────────────────────────
-- O corpo é o da 9224 (última definição), com a ocupação externa entrando onde a
-- capacidade já era comparada. Nenhuma outra regra foi movida.
create or replace function public.fn_calendar_service_check(p_org uuid,p_type uuid,p_start timestamptz,p_owner uuid default null,p_ignore uuid default null,p_now timestamptz default now(),p_space uuid default null,p_party integer default null)
returns jsonb language plpgsql stable security definer set search_path=public as $$
declare t public.calendar_event_types;s public.calendar_service_schedule;local_start timestamp;minute integer;priority_date boolean;priority_fixed boolean;
  rule_count integer;duration integer;end_at timestamptz;start_inflated timestamptz;end_inflated timestamptz;limit_value integer;occupied integer;
  person record;resource record;google jsonb;google_service jsonb;selected_owner uuid;available_owners uuid[]:='{}';own_occ uuid;held integer;consumed integer;coverage_failed boolean:=false;destination uuid;
  service_busy integer:=0;free_slots integer;
  party integer;chosen_space uuid;row_space uuid;row_party integer;space_count integer;space_name text;space_sector text;space_capacity integer;space_occupied integer:=0;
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
  -- A ocupação externa do serviço é CONTADA (quantos eventos opacos simultâneos), não presumida: o evento
  -- de uma agenda compartilhada consome uma vaga do período, e a decisão fica onde a capacidade é comparada.
  google_service:=public.fn_calendar_service_google_state(p_org,p_type,null,start_inflated,end_inflated);
  if not (google_service->>'coverage_verified')::boolean then return jsonb_build_object('available',false,'reason','availability_unverified');end if;
  if exists(select 1 from public.calendar_service_blocks where organization_id=p_org and scope_kind='service'
    and event_type_id=p_type and archived_at is null and starts_at<end_inflated and ends_at>start_inflated)
    then return jsonb_build_object('available',false,'reason','blocked');end if;
  if p_owner is not null and not exists(select 1 from public.calendar_service_professionals where organization_id=p_org and event_type_id=p_type and user_id=p_owner)
    then return jsonb_build_object('available',false,'reason','professional_not_eligible');end if;
  for person in select user_id from public.calendar_service_professionals where organization_id=p_org and event_type_id=p_type
    and (p_owner is null or user_id=p_owner) order by user_id loop
    google:=public.fn_calendar_service_google_state(p_org,p_type,person.user_id,start_inflated,end_inflated);
    if not (google->>'coverage_verified')::boolean then coverage_failed:=true;continue;end if;
    -- As fontes do SERVIÇO não tornam cada profissional ocupado: só a agenda dele (`counts_for_conflicts`
    -- da própria conexão). A reserva externa compartilhada concorre por vaga, abaixo.
    if coalesce((google->>'owner_busy_count')::integer,0)=0 and public.fn_calendar_service_person_available(p_org,person.user_id,start_inflated,end_inflated,p_ignore,case when t.booking_mode<>'individual' then p_type else null end)
      then available_owners:=array_append(available_owners,person.user_id);end if;
  end loop;
  if (t.booking_mode='individual' or exists(select 1 from public.calendar_service_professionals where organization_id=p_org and event_type_id=p_type))
    and cardinality(available_owners)=0 then return jsonb_build_object('available',false,'reason',case when coverage_failed then 'availability_unverified' else 'professional_unavailable' end);end if;
  service_busy:=greatest(coalesce((google_service->>'busy_count')::integer,0),0);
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
  -- O evento externo soma em `occupied` como uma reserva de uma pessoa; sem teto declarado
  -- ('coletivo sem limite') não há vaga a consumir e nada bloqueia.
  occupied:=occupied+service_busy;
  -- No modo individual a vaga é a profissional livre: cada evento externo simultâneo ocupa UMA delas.
  -- Esgotadas as vagas, o horário continua bloqueado — a agenda compartilhada nunca vale por todas.
  -- Com `p_owner` a vaga já é aquela pessoa (a agenda dela é quem decide, acima): o evento compartilhado
  -- não pode consumir duas vezes o mesmo assento.
  free_slots:=cardinality(available_owners);
  if t.booking_mode='individual' and p_owner is null then
    free_slots:=greatest(free_slots-service_busy,0);
    if cardinality(available_owners)>0 and free_slots=0 then
      return jsonb_build_object('available',false,'reason','capacity_reached','occupied',occupied,
        'capacity_limit',(select count(*) from public.calendar_service_professionals where organization_id=p_org
          and event_type_id=p_type),'party_size',party);
    end if;
  end if;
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
      case when limit_value is null then free_slots else least(limit_value-occupied,free_slots) end
      when limit_value is null then null else limit_value-occupied end,
    'party_size',party,'space_id',chosen_space,'space_name',space_name,'space_sector',space_sector,'space_capacity',space_capacity,
    'space_occupied',space_occupied,'space_remaining_capacity',case when chosen_space is null then null else space_capacity-space_occupied end,
    'service_revision',t.service_revision,'coverage_verified',true,'destination_calendar_id',destination,'service_publication_mode',t.service_publication_mode,'requires_confirmation',t.requires_confirmation);
end $$;
revoke all on function public.fn_calendar_service_check(uuid,uuid,timestamptz,uuid,uuid,timestamptz,uuid,integer) from public,anon,authenticated;
grant execute on function public.fn_calendar_service_check(uuid,uuid,timestamptz,uuid,uuid,timestamptz,uuid,integer) to service_role;

notify pgrst,'reload schema';
