-- manifest: **A grade da Agenda passa a mostrar o que já trava o serviço** — bloqueio de serviço, bloqueio de recurso (aparelho locado) e o ocupado das "Agendas que bloqueiam este serviço" viram faixa de leitura na grade, lidos por `fn_agenda_bloqueios_do_servico`. O `busy` de `fn_calendar_service_google_state` passa a sair de `fn_calendar_service_busy_ranges`, a MESMA função que a grade lê: uma régua só, para a tela não discordar da IA nem da marcação. Aditiva e idempotente: `create or replace`, nenhuma regra de disponibilidade muda.
--
-- 5852 — a grade mostra o que a IA já sabe bloqueado.
--
-- ─── O defeito, medido ──────────────────────────────────────────────────────
--
-- Clínicas que locam aparelhos travam UM serviço sem fechar o dia do
-- profissional, de três formas: `calendar_service_blocks` com
-- `scope_kind='service'`, a mesma tabela com `scope_kind='resource'` (o aparelho
-- locado) e uma agenda Google em "Agendas que bloqueiam este serviço"
-- (`calendar_service_calendar_sources`). O motor — `fn_calendar_service_check`,
-- chamado pela prévia, pelo agente de IA e pela gravação — respeita as três.
--
-- A GRADE não lê nenhuma delas: ela desenha compromissos (`calendar_appointments`)
-- e "Dias fora da rotina" (`calendar_availability_exceptions`, que são por
-- PESSOA). Resultado: o dia do laser locado aparece livre, do mesmo jeito que
-- qualquer outro, e a equipe só descobre ao tentar marcar — ou indo em Tipo →
-- Programação → "Conferir horários salvos", um serviço e um dia por vez.
--
-- ─── A decisão: uma função, duas telas ──────────────────────────────────────
--
-- A leitura nasce em `fn_agenda_bloqueios_do_servico`, e a parte de terceiro
-- dela — o ocupado das agendas que bloqueiam o serviço — NÃO é uma segunda
-- regra: `fn_calendar_service_busy_ranges` é a mesma consulta que já respondia
-- `busy` em `fn_calendar_service_google_state`, extraída para ser chamada pelos
-- dois. O `google_state` passa a perguntar a ela, então o que a grade desenha e
-- o que o motor recusa saem da MESMA linha de SQL. Duas cópias da mesma regra
-- divergem no dia em que só uma muda — é o defeito que esta frente já pagou
-- caro (#525, #896).
--
-- Os filtros copiados são os do motor, um por um: `status<>'cancelled'`,
-- `transparency='opaque'` (no Google, `transparent` é "livre") e a exclusão do
-- evento que É um compromisso do CRM já publicado (`google_event_id`), que
-- senão contaria duas vezes: uma como card, outra como bloqueio.
--
-- ─── O que fica de fora, de propósito ───────────────────────────────────────
--
--   * o TÍTULO do evento externo. A função devolve o NOME DA AGENDA (o que o
--     operador cadastrou e vê na tela de conexões), nunca o resumo do
--     compromisso — a mesma cautela da migration 0261: "consulta médica" não
--     vira linha na grade do gestor.
--   * `scope_kind='professional'`: esse já é o dia da pessoa, e a grade já o
--     mostra pela ausência de horário e pelo "Fechado" de `Dias fora da rotina`.
--   * serviço inativo (`is_active=false`): bloqueio de serviço que não é
--     oferecido não é informação de planejamento.
--   * o buffer do serviço (`buffer_before/after`): o motor infla a janela para
--     RECUSAR, e a faixa desenha o intervalo que o operador cadastrou — a mesma
--     escolha que a faixa de "Dias fora da rotina" já faz.
--
-- ─── Forma ─────────────────────────────────────────────────────────────────
--
-- `fn_calendar_service_busy_ranges` devolve linhas (uma por evento ocupado, com
-- a fatia crua; quem recorta por dia é a grade) e `fonte` diz de qual dos dois
-- conjuntos ela veio: `service` são as "Agendas que bloqueiam este serviço" e
-- `owner` são as agendas pessoais de quem atende (`counts_for_conflicts`). A
-- grade só desenha `service`; `owner` continua desenhado como ocupação do
-- Google, no bloco da pessoa.
--
-- `fn_agenda_bloqueios_do_servico` devolve um array JSON já resolvido para a
-- tela: `id`, `tipo` (`servico` | `recurso` | `agenda`), `nome` (do serviço ou
-- do aparelho), `fonte` (nome da agenda, só no caso `agenda`), `motivo`,
-- `comeca` e `termina` em ISO. A rota não junta tabela nenhuma: o recorte de
-- organização e o de data moram aqui, num lugar só.

-- ─── 1. O ocupado das agendas, extraído do motor ────────────────────────────
--
-- Mesma junção e mesmos filtros de `fn_calendar_service_google_state` (0716).
-- A diferença é só a forma: lá é um booleano por janela, aqui são as fatias.
create or replace function public.fn_calendar_service_busy_ranges(p_org uuid,p_type uuid,p_owner uuid,p_de timestamptz,p_ate timestamptz)
returns table (fonte text,fonte_id uuid,fonte_nome text,inicia_em timestamptz,termina_em timestamptz)
language sql stable security definer set search_path=public as $$
  select case when exists(select 1 from public.calendar_service_calendar_sources s
                            where s.organization_id=p_org and s.event_type_id=p_type and s.calendar_id=k.id)
              then 'service' else 'owner' end,
    k.id,k.name,e.starts_at,e.ends_at
    from public.calendar_connection_calendars k
    join public.calendar_connections c on c.organization_id=k.organization_id and c.id=k.connection_id
    join public.calendar_external_events e on e.organization_id=p_org and e.connection_id=k.connection_id and e.external_calendar_id=k.external_calendar_id
    where k.organization_id=p_org and (
        exists(select 1 from public.calendar_service_calendar_sources s where s.organization_id=p_org and s.event_type_id=p_type and s.calendar_id=k.id)
        or (p_owner is not null and c.user_id=p_owner and k.counts_for_conflicts))
      and e.starts_at<p_ate and e.ends_at>p_de and e.status<>'cancelled' and e.transparency='opaque'
      and not exists(select 1 from public.calendar_appointments a where a.organization_id=p_org and a.google_connection_id=e.connection_id
        and a.google_calendar_id=e.external_calendar_id and a.google_event_id=e.external_event_id);
$$;
revoke all on function public.fn_calendar_service_busy_ranges(uuid,uuid,uuid,timestamptz,timestamptz) from public,anon,authenticated;
grant execute on function public.fn_calendar_service_busy_ranges(uuid,uuid,uuid,timestamptz,timestamptz) to service_role;

-- ─── 2. O motor passa a perguntar a ela ─────────────────────────────────────
--
-- `coverage_verified` e `source_count` ficam byte a byte como estavam: a
-- mudança é SÓ de onde sai `busy`. Substituir a cópia pela chamada é o que
-- impede a grade e a IA de discordarem no futuro — quem mexer no que ocupa
-- mexe numa função só, e as duas enxergam a mudança.
create or replace function public.fn_calendar_service_google_state(p_org uuid,p_type uuid,p_owner uuid,p_start timestamptz,p_end timestamptz)
returns jsonb language sql stable security definer set search_path=public as $$
  with sources as (
    select k.connection_id,k.external_calendar_id,k.available,k.access_role,k.sync_coverage,k.sync_error,k.last_sync_at,
      c.status connection_status,m.revoked_at,c.user_id connection_owner,m.user_id active_member
      from public.calendar_connection_calendars k
      join public.calendar_connections c on c.organization_id=k.organization_id and c.id=k.connection_id
      left join public.user_organizations m on m.organization_id=c.organization_id and m.user_id=c.user_id
      where k.organization_id=p_org and (
        exists(select 1 from public.calendar_service_calendar_sources s where s.organization_id=p_org and s.event_type_id=p_type and s.calendar_id=k.id)
        or (p_owner is not null and c.user_id=p_owner and k.counts_for_conflicts))
  ) select jsonb_build_object('coverage_verified',not exists(select 1 from sources s where s.active_member is null or s.revoked_at is not null
      or not s.available or s.connection_status<>'healthy' or s.access_role not in ('owner','writer','reader','writerWithoutPrivateAccess')
      or s.sync_coverage is null or s.sync_error is not null or s.last_sync_at is null or s.last_sync_at<now()-interval '30 minutes'
      or (s.sync_coverage->>'window_start')::timestamptz>p_start or (s.sync_coverage->>'window_end')::timestamptz<p_end),
    'busy',exists(select 1 from public.fn_calendar_service_busy_ranges(p_org,p_type,p_owner,p_start,p_end)),
    'source_count',(select count(*) from sources));
$$;
revoke all on function public.fn_calendar_service_google_state(uuid,uuid,uuid,timestamptz,timestamptz) from public,anon,authenticated;
grant execute on function public.fn_calendar_service_google_state(uuid,uuid,uuid,timestamptz,timestamptz) to service_role;

-- ─── 3. A leitura da grade ──────────────────────────────────────────────────
--
-- Uma chamada por janela, e a resposta já vem com nome resolvido. A guarda de
-- papel é a mesma das outras leituras de serviço (`fn_calendar_service_read`,
-- `fn_calendar_service_preview`): membro da organização com `viewer` ou mais.
create or replace function public.fn_agenda_bloqueios_do_servico(p_org uuid,p_de timestamptz,p_ate timestamptz)
returns jsonb language plpgsql stable security definer set search_path=public as $$
declare result jsonb;
begin
  if auth.uid() is not null and not public.fn_role_at_least(p_org,'viewer') then raise exception 'service_forbidden' using errcode='42501';end if;
  if p_de is null or p_ate is null or p_ate<=p_de then raise exception 'bloqueios_window_invalid' using errcode='22023';end if;
  select coalesce(jsonb_agg(item order by item->>'comeca',item->>'id'),'[]'::jsonb) into result from (
    -- Bloqueio de SERVIÇO: o tipo inteiro fora do ar (manutenção, feriado do serviço).
    select jsonb_build_object('id',b.id,'tipo','servico','nome',t.name,'fonte',null,'motivo',b.reason,
      'comeca',b.starts_at,'termina',b.ends_at) item
      from public.calendar_service_blocks b
      join public.calendar_event_types t on t.organization_id=b.organization_id and t.id=b.event_type_id
      where b.organization_id=p_org and b.scope_kind='service' and b.archived_at is null and t.is_active
        and b.starts_at<p_ate and b.ends_at>p_de
    union all
    -- Bloqueio de RECURSO: o aparelho locado, a sala emprestada. O serviço segue
    -- oferecido para quem não depende dele.
    select jsonb_build_object('id',b.id,'tipo','recurso','nome',r.name,'fonte',null,'motivo',b.reason,
      'comeca',b.starts_at,'termina',b.ends_at) item
      from public.calendar_service_blocks b
      join public.calendar_resources r on r.organization_id=b.organization_id and r.id=b.resource_id
      where b.organization_id=p_org and b.scope_kind='resource' and b.archived_at is null
        and b.starts_at<p_ate and b.ends_at>p_de
    union all
    -- Agenda externa em "Agendas que bloqueiam este serviço": o ocupado dela
    -- fecha o serviço, e o rótulo diz QUAL agenda fechou.
    select jsonb_build_object('id',s.event_type_id::text||':'||f.fonte_id::text||':'||extract(epoch from f.inicia_em)::text||':'||extract(epoch from f.termina_em)::text,
      'tipo','agenda','nome',t.name,'fonte',f.fonte_nome,'motivo',null,
      'comeca',f.inicia_em,'termina',f.termina_em) item
      from (select distinct s.event_type_id from public.calendar_service_calendar_sources s where s.organization_id=p_org) s
      join public.calendar_event_types t on t.organization_id=p_org and t.id=s.event_type_id and t.is_active
      cross join lateral public.fn_calendar_service_busy_ranges(p_org,s.event_type_id,null,p_de,p_ate) f
      where f.fonte='service'
  ) x;
  return result;
end $$;
revoke all on function public.fn_agenda_bloqueios_do_servico(uuid,timestamptz,timestamptz) from public,anon;
grant execute on function public.fn_agenda_bloqueios_do_servico(uuid,timestamptz,timestamptz) to authenticated,service_role;

notify pgrst,'reload schema';
