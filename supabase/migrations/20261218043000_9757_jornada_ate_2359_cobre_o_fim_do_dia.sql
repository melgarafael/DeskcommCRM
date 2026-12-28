-- manifest: **A jornada até 23:59 cobre o dia até a meia-noite, também na agenda (#6584).** `fn_calendar_service_person_available` passa a ler o fim de janela `23:59` como 1440 (a meia-noite seguinte), a MESMA regra de `minutoDoFimDaJanela` (lib/routing/eligibility.ts), que o selo de plantão, o roteamento e `horariosLivres` usam. O fim `24:00` já dava 1440 pela conta de sempre (`24*60+0`); o que muda é só o `23:59`, que a tela grava porque o `<input type="time">` não escreve 24:00. Sem isto a agenda oferecia o horário que termina à meia-noite (o TS) e o banco o recusava, ou o selo dizia "de plantão" às 23:59 e a agenda não. Corpo idêntico à última definição vigente (migration 9500), uma expressão trocada; assinatura, `search_path`, `security definer` e grants inalterados. Idempotente (`create or replace`); espelho no apêndice do `supabase/baseline.sql`, antes da VARREDURA anon. Refs #6584.
--
-- O DEFEITO, MEDIDO NA MAIN @ 9d6f9b39a5
--
-- `lib/schemas/routing.ts:22` recusava o fim `24:00`, e `lib/routing/eligibility.ts:90`
-- comparava `hhmm < w.end` com fim exclusivo. Quem publicou 00:00–23:59 (o "dia
-- inteiro" possível na tela) saía do plantão e do roteamento entre 23:59:00 e
-- 23:59:59, todo dia. O conserto do TS lê `23:59` como 1440; esta função lia
-- `23:59` como 1439 (`split_part`), então precisa da mesma leitura para a agenda
-- e o resto do produto não divergirem sobre a mesma jornada.
--
-- POR QUE `23:59` VIRA FIM DO DIA, E NÃO UMA MIGRAÇÃO DE DADOS PARA `24:00`
--
-- A doutrina de packaging não deixa a atualização pedir que o operador edite à
-- mão; quem salvou 00:00–23:59 tem de parar de perder o minuto sozinho. Reescrever
-- os dados para `24:00` não basta: a tela continuaria gravando `23:59` (o campo de
-- horário não escreve 24:00). O custo da leitura é um minuto: 08:00–23:59 passa a
-- cobrir também 23:59–24:00. Nenhum outro fim muda.

create or replace function public.fn_calendar_service_person_available(p_org uuid,p_owner uuid,p_start timestamptz,p_end timestamptz,p_ignore uuid default null,p_type uuid default null)
returns boolean language plpgsql stable security definer set search_path=public as $$
declare schedule jsonb;zone text; local_start timestamp;local_end timestamp;day_date date;start_min integer;end_min integer;windows int4multirange;
begin
  if not exists(select 1 from public.user_organizations where organization_id=p_org and user_id=p_owner and revoked_at is null) then return false;end if;
  select a.schedule into schedule from public.attendant_availability a where a.organization_id=p_org and a.user_id=p_owner and a.is_available;
  if not found or jsonb_typeof(schedule->'windows')<>'array' then return false;end if;
  zone:=coalesce(nullif(schedule->>'timezone',''),'America/Sao_Paulo');
  -- Nome no formato Área/Local vai direto ao `at time zone` (inválido levanta 22023, capturado abaixo).
  -- Qualquer outra forma ainda passa pelo catálogo: `-03:00` seria lido como POSIX, com o sinal invertido.
  if zone !~ '^[A-Za-z_]+(/[A-Za-z0-9_+-]+)+$' then
    if not exists(select 1 from pg_timezone_names where name=zone) then return false;end if;
  end if;
  local_start:=p_start at time zone zone;local_end:=p_end at time zone zone;day_date:=local_start::date;
  if local_end::date<>day_date and local_end::time<>'00:00:00' then return false;end if;
  start_min:=extract(hour from local_start)::int*60+extract(minute from local_start)::int;
  end_min:=case when local_end::date<>day_date then 1440 else extract(hour from local_end)::int*60+extract(minute from local_end)::int end;
  if end_min<=start_min then return false;end if;
  select range_agg(r) into windows from (
    select int4range(split_part(w->>'start',':',1)::int*60+split_part(w->>'start',':',2)::int,
      case when w->>'end'='23:59' then 1440 else split_part(w->>'end',':',1)::int*60+split_part(w->>'end',':',2)::int end,'[)') r
      from jsonb_array_elements(schedule->'windows') w where (w->>'dow')::int=extract(dow from local_start)::int
    union all select int4range(start_minute,end_minute,'[)') from public.calendar_availability_exceptions
      where organization_id=p_org and user_id=p_owner and exception_date=day_date and not is_unavailable
  ) x;
  if not coalesce(windows @> int4range(start_min,end_min,'[)'),false) then return false;end if;
  if exists(select 1 from public.calendar_availability_exceptions where organization_id=p_org and user_id=p_owner and exception_date=day_date and is_unavailable
    and start_minute<end_min and end_minute>start_min) then return false;end if;
  if exists(select 1 from public.calendar_appointments a where a.organization_id=p_org and a.id is distinct from p_ignore
    and a.status in ('pending','confirmed') and a.starts_at<p_end and a.ends_at>p_start
    and (
      (a.owner_user_id=p_owner
        and not (p_type is not null and a.event_type_id=p_type
          and a.starts_at-make_interval(mins=>(select buffer_before_minutes from public.calendar_event_types where organization_id=p_org and id=p_type))=p_start
          and a.ends_at+make_interval(mins=>(select buffer_after_minutes from public.calendar_event_types where organization_id=p_org and id=p_type))=p_end
          and a.service_occurrence_id is not null and a.service_booking_mode in ('collective_limited','collective_unlimited')))
      or exists(select 1 from public.calendar_appointment_responsibles r
        where r.organization_id=a.organization_id and r.appointment_id=a.id and r.user_id=p_owner)
    )) then return false;end if;
  if exists(select 1 from public.calendar_service_blocks where organization_id=p_org and scope_kind='professional' and owner_user_id=p_owner and archived_at is null
    and starts_at<p_end and ends_at>p_start) then return false;end if;
  return true;
exception when invalid_text_representation or data_exception then return false;
end $$;

revoke all on function public.fn_calendar_service_person_available(uuid,uuid,timestamptz,timestamptz,uuid,uuid) from public,anon,authenticated;
grant execute on function public.fn_calendar_service_person_available(uuid,uuid,timestamptz,timestamptz,uuid,uuid) to service_role;
