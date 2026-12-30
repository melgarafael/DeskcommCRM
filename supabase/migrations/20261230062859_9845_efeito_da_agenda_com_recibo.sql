-- manifest: **O compromisso e o recibo da `Idempotency-Key` são gravados na mesma transação.** `fn_agenda_com_recibo` roda a escrita da agenda (criar ou alterar) e, no mesmo commit, `fn_agenda_grava_recibo` transforma a reserva da chave em recibo. A reserva só vale para quem ainda tem o bilhete (`expires_at` lido na hora de reservar): se outra tentativa assumiu a chave, `idempotency_reservation_lost` desfaz a escrita inteira. Nenhuma tabela nem coluna muda; a versão anterior do CRM continua escrevendo como escrevia. Gate: `tests/invariants/agenda-efeito-com-recibo.test.ts`.
--
-- Antes, o compromisso era gravado numa requisição e o recibo em outra. Entre as duas, uma
-- queda deixava o compromisso sem recibo, e a repetição do pedido não tinha como saber que ele
-- já existia: com duas salas livres, escolhia a segunda.
--
-- DUAS FUNÇÕES, E O PORQUÊ. A escrita da agenda roda com os privilégios de QUEM CHAMA
-- (`security invoker`): pela sessão de uma pessoa, a RLS e as funções da agenda decidem como
-- sempre. O recibo é do servidor, e a sessão pode não ter privilégio na tabela dele, então só
-- essa parte é `security definer`, presa ao endpoint da agenda, à organização de quem chama e
-- ao bilhete da reserva.

create or replace function public.fn_agenda_grava_recibo(p_org uuid, p_recibo jsonb, p_corpo jsonb)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_chave text := p_recibo->>'key';
  v_endpoint text := p_recibo->>'endpoint';
begin
  if v_endpoint is null or v_endpoint not in ('/api/v1/agenda/agendamentos', '/api/v1/agenda/agendamentos/:id')
    or (auth.uid() is not null and not public.fn_role_at_least(p_org, 'agent')) then
    raise exception 'agenda_receipt_forbidden' using errcode = '42501';
  end if;

  -- `exclusive`: a chave é da OPERAÇÃO, e não de cada ação. Marcar e remarcar ao mesmo tempo com
  -- a mesma chave têm reservas diferentes; a trava põe as duas em fila, e a segunda vê o recibo
  -- da primeira e é desfeita. Quem a liga é a chamada com o contexto do Protocolo DeskLabs; sem
  -- ela, cada ação continua com a própria chave, como sempre foi.
  if coalesce((p_recibo->>'exclusive')::boolean, false) then
    perform pg_advisory_xact_lock(hashtextextended('agenda_operacao:' || p_org::text || ':' || v_chave, 0));
    if exists (
      select 1 from public.idempotency_keys
       where organization_id = p_org and key = v_chave and endpoint <> v_endpoint
         and endpoint in ('/api/v1/agenda/agendamentos', '/api/v1/agenda/agendamentos/:id')
         and status_code < 400 and expires_at > now()
    ) then
      raise exception 'idempotency_conflict' using errcode = 'PT409';
    end if;
  end if;

  update public.idempotency_keys
     set status_code = (p_recibo->>'status')::integer,
         response_body = p_corpo,
         expires_at = (p_recibo->>'expires_at')::timestamptz
   where organization_id = p_org and key = v_chave and endpoint = v_endpoint
     and status_code is null
     and expires_at = (p_recibo->>'reserved_until')::timestamptz;
  if not found then
    raise exception 'idempotency_reservation_lost' using errcode = 'PT409';
  end if;
end $$;
revoke execute on function public.fn_agenda_grava_recibo(uuid, jsonb, jsonb) from public, anon;
grant execute on function public.fn_agenda_grava_recibo(uuid, jsonb, jsonb) to authenticated, service_role;

-- `p_efeito` é o nome da escrita, de uma lista fechada, e `p_args` são os argumentos dela, menos
-- `p_org`. Devolve o que a escrita devolve.
create or replace function public.fn_agenda_com_recibo(p_org uuid, p_recibo jsonb, p_efeito text, p_args jsonb)
returns jsonb language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  v_saida jsonb;
  v_linha jsonb;
  v_corpo jsonb;
  v_colunas text;
begin
  case p_efeito
    when 'insert' then
      -- As colunas são as que vieram, como no INSERT direto do PostgREST; a organização é a do parâmetro.
      v_linha := p_args || jsonb_build_object('organization_id', p_org);
      select string_agg(quote_ident(k), ', ') into v_colunas from jsonb_object_keys(v_linha) k;
      execute format('insert into public.calendar_appointments as a (%1$s)
        select %1$s from jsonb_populate_record(null::public.calendar_appointments, $1) returning to_jsonb(a)', v_colunas)
        into v_saida using v_linha;
    when 'fn_appointment_insert_with_responsibles' then
      v_saida := public.fn_appointment_insert_with_responsibles(p_org, p_args->'p_f',
        array(select u::uuid from jsonb_array_elements_text(p_args->'p_responsibles') u));
    when 'fn_calendar_service_book' then
      v_saida := public.fn_calendar_service_book(p_org, p_args->'p_actor', p_args->'p_input', nullif(p_args->'p_execution', 'null'::jsonb));
    when 'fn_calendar_service_book_group' then
      v_saida := public.fn_calendar_service_book_group(p_org, p_args->'p_actor', p_args->'p_input', nullif(p_args->'p_execution', 'null'::jsonb));
    when 'fn_appointment_change' then
      v_saida := public.fn_appointment_change(p_org, (p_args->>'p_id')::uuid, (p_args->>'p_revision')::bigint, p_args->'p_patch');
    else
      raise exception 'agenda_effect_unknown' using errcode = '22023';
  end case;

  v_linha := case when jsonb_typeof(v_saida) = 'array' then v_saida->0 else v_saida end;
  if p_recibo->>'endpoint' = '/api/v1/agenda/agendamentos' then
    -- O recibo da criação guarda o que identifica o compromisso, nunca notas ou descrição.
    select jsonb_object_agg(c.key, c.value) into v_corpo from jsonb_each(v_linha) c
     where c.key in ('id', 'starts_at', 'ends_at', 'status', 'time_zone', 'revision', 'meeting_state', 'meeting_url')
        or (c.key in ('service_occurrence_id', 'service_space_id') and c.value <> 'null'::jsonb);
    if jsonb_typeof(v_saida) = 'array' then
      v_corpo := v_corpo || jsonb_build_object('appointments',
        (select jsonb_agg(jsonb_build_object('id', a->'id')) from jsonb_array_elements(v_saida) a));
    end if;
  else
    v_corpo := v_linha;
  end if;
  perform public.fn_agenda_grava_recibo(p_org, p_recibo, v_corpo || coalesce(p_recibo->'attach', '{}'::jsonb));
  return v_saida;
end $$;
revoke execute on function public.fn_agenda_com_recibo(uuid, jsonb, text, jsonb) from public, anon;
grant execute on function public.fn_agenda_com_recibo(uuid, jsonb, text, jsonb) to authenticated, service_role;

notify pgrst, 'reload schema';
