-- manifest: **Passagem para pessoa tem uma conta só.** `fn_passagens_para_pessoa` conta uma por linha do registro `passagens_de_atendimento`; `fn_uso_de_ia` (`handoffs`) e `fn_atrito_metrics` (`cliente.pedidos_de_humano`) passam a usá-la no lugar do evento e da atividade do negócio, e ganham `passagens_registro_desde`, que diz desde quando a conta vale no período pedido. A data vem de `fn_passagens_registro_desde` (`security definer`, só a data: ela é da empresa, não de quem olha), que ignora o alerta de resposta retida pelo teto de envio. A policy de leitura de `passagens_de_atendimento` mantém a MESMA visibilidade e deixa de chamar `fn_role_at_least` e `fn_can_view_conversation` por linha. Índice `passagens_por_data`. Assinaturas, chaves anteriores e grants inalterados. Gates: `tests/invariants/passagens-conta-unica.test.ts` e `passagens-policy-segue-a-conversa.test.ts`.
--
-- As três telas que mostram "passagem para pessoa" contavam fontes diferentes: Uso lia o
-- evento, Atrito a atividade do negócio (que não existe para contato sem negócio) e Evolução
-- o aviso somado ao evento. A conta passa a ser uma: UMA POR LINHA DO REGISTRO
-- `passagens_de_atendimento`. Não há deduplicação: a mesma conversa pode ter mais de uma.
--
-- O passado anterior ao registro não é reconstruído. Quando o período pedido tem sinal
-- antigo de passagem anterior à primeira linha do registro, `registro_desde` diz desde
-- quando a conta vale; sem linha nenhuma, devolve o fim do período.
create index if not exists passagens_por_data
  on public.passagens_de_atendimento (organization_id, criado_em);

-- A MESMA visibilidade, resolvida uma vez por consulta. `fn_role_at_least` e
-- `fn_can_view_conversation` rodavam por linha (cerca de 1 ms cada passagem), e a tela de Uso
-- passava do limite de tempo do banco com alguns milhares de passagens. O predicado de dentro
-- é `fn_can_view_conversation` escrita em conjunto, e NÃO pode sair: a policy de
-- `conversations` admite também participante e colega de setor, que não leem o briefing.
-- Gate: tests/invariants/passagens-policy-segue-a-conversa.test.ts.
--
-- Apagar e criar, e não `alter`: quando uma policy falta, o `update.sh` a refaz a partir do
-- último `create` deste arquivo, e com `alter` ele traria de volta a versão linha a linha.
drop policy if exists tenant_isolation_passagens_de_atendimento_select on public.passagens_de_atendimento;
create policy tenant_isolation_passagens_de_atendimento_select
  on public.passagens_de_atendimento
  for select to authenticated
  using (
    organization_id in (
      select m.org from public.fn_user_org_ids() as m(org)
       where public.fn_role_at_least(m.org, 'agent')
    )
    and exists (
      select 1
        from public.conversations c
       where c.organization_id = passagens_de_atendimento.organization_id
         and c.id = passagens_de_atendimento.conversation_id
         and (
           (select public.fn_is_platform_admin())
           or c.organization_id in (
             select s.organization_id from public.fn_conversation_scope() s where s.org_wide_read
           )
           or (
             c.assigned_to_user_id = (select auth.uid())
             and c.organization_id in (select s.organization_id from public.fn_conversation_scope() s)
           )
           or (
             c.assigned_to_user_id is null
             and c.organization_id in (
               select s.organization_id from public.fn_conversation_scope() s where s.sees_unassigned
             )
           )
         )
    )
  );

-- A data em que o registro começou é fato da EMPRESA, não de quem olha. Com a RLS, o
-- atendente que não vê a primeira passagem (de um colega) compararia os sinais antigos que
-- alcança com a primeira linha que ELE alcança, e a tela avisaria uma falta que não existe.
-- Por isso os dois lados da comparação moram aqui, sobre o mesmo conjunto. Devolve só uma
-- data: nada de quem é o contato ou a conversa. Mas quem é da empresa e varia o período
-- consegue deduzir quando houve sinais antigos de passagem, mesmo de conversa que não vê.
create or replace function public.fn_passagens_registro_desde(
  p_org uuid,
  p_desde timestamptz,
  p_ate timestamptz
)
returns timestamptz
  language sql
  stable
  security definer
  set search_path = ''
as $$
  with registro as (
    select min(p.criado_em) as desde
      from public.passagens_de_atendimento p
     where p.organization_id = p_org
  ),
  sinal_antigo as (
    select least(
      (select min(e.created_at) from public.event_log e
        where e.organization_id = p_org and e.event_type = 'ai.handoff_triggered'
          and e.created_at >= p_desde and e.created_at < p_ate),
      -- O alerta de resposta retida pelo teto de envio usa o mesmo `kind` sem haver passagem.
      -- Os títulos vêm de lib/agent-engine/agent/fim/titulos-do-teto.ts.
      (select min(i.created_at) from public.agent_inbox_items i
        where i.organization_id = p_org and i.kind = 'handoff'
          and i.title not like 'Lead com % represado pelo cap de envio%'
          and i.created_at >= p_desde and i.created_at < p_ate),
      (select min(a.performed_at) from public.crm_lead_activities a
        where a.organization_id = p_org and a.type = 'handoff_triggered'
          and a.performed_at >= p_desde and a.performed_at < p_ate)
    ) as em
  )
  -- Folga de 5 minutos: na MESMA passagem, a atividade e o evento são gravados instantes
  -- antes da linha do registro, e a primeira passagem de uma empresa nova não é passado.
  select case
           when r.desde is null and s.em is not null then p_ate
           when s.em < r.desde - interval '5 minutes' then r.desde
         end
    from registro r, sinal_antigo s
   -- Sem pessoa na sessão é o servidor (`anon` não executa); pessoa, só da própria empresa.
   where auth.uid() is null
      or p_org in (select public.fn_user_org_ids());
$$;

comment on function public.fn_passagens_registro_desde(uuid, timestamptz, timestamptz) is
  'Desde quando a conta de passagens vale, só quando [p_desde, p_ate) tem sinal antigo anterior ao registro; nulo fora disso e para quem não é da organização. security definer porque a data é da organização, não de quem olha; devolve só a data.';

revoke execute on function public.fn_passagens_registro_desde(uuid, timestamptz, timestamptz)
  from public, anon;
grant  execute on function public.fn_passagens_registro_desde(uuid, timestamptz, timestamptz)
  to authenticated, service_role;

create or replace function public.fn_passagens_para_pessoa(
  p_org uuid,
  p_desde timestamptz,
  p_ate timestamptz
)
returns jsonb
  language sql
  stable
  security invoker
  set search_path = ''
as $$
  with por_dia as (
    select (p.criado_em at time zone 'UTC')::date as dia, count(*) as n
      from public.passagens_de_atendimento p
     where p.organization_id = p_org
       and p.criado_em >= p_desde
       and p.criado_em < p_ate
     group by 1
  )
  select jsonb_build_object(
    'total', (select coalesce(sum(d.n), 0) from por_dia d),
    'por_dia', (select coalesce(jsonb_object_agg(d.dia::text, d.n), '{}'::jsonb) from por_dia d),
    'registro_desde', public.fn_passagens_registro_desde(p_org, p_desde, p_ate)
  );
$$;

comment on function public.fn_passagens_para_pessoa(uuid, timestamptz, timestamptz) is
  'A conta única de passagens para pessoa: uma por linha de passagens_de_atendimento, sem deduplicar, em [p_desde, p_ate). Devolve total, por_dia (UTC) e registro_desde (desde quando a conta vale, só quando o período tem sinal antigo anterior ao registro). security invoker: a RLS isola; p_org é defesa em profundidade.';

revoke execute on function public.fn_passagens_para_pessoa(uuid, timestamptz, timestamptz)
  from public, anon;
grant  execute on function public.fn_passagens_para_pessoa(uuid, timestamptz, timestamptz)
  to authenticated, service_role;

-- Corpo vigente de `fn_uso_de_ia` (9366), com a fonte de `handoffs` trocada e a chave nova.
create or replace function public.fn_uso_de_ia(
  p_org uuid,
  p_desde timestamptz,
  p_ate timestamptz,
  p_agent_id uuid default null,
  p_purpose text default null
)
returns jsonb
  language sql
  stable
  security invoker
  set search_path to 'public', 'pg_temp'
as $$
  with chamadas as (
    select (c.created_at at time zone 'UTC')::date as dia,
           c.purpose,
           c.cost_cents,
           c.input_tokens,
           c.output_tokens,
           c.cache_read_tokens,
           c.cache_write_tokens,
           c.latency_ms
      from public.llm_calls c
     where c.organization_id = p_org
       and c.created_at >= p_desde
       and c.created_at <= p_ate
       and (p_agent_id is null or c.agent_id = p_agent_id)
       and (p_purpose is null or c.purpose = p_purpose)
  ),
  jobs_de_turno as (
    select distinct c.job_id
      from public.llm_calls c
     where c.organization_id = p_org
       and c.created_at >= p_desde
       and c.created_at <= p_ate
       and c.purpose in ('agent_turn', 'followup_turn')
       and c.status = 'ok'
       and c.job_id is not null
       and (p_agent_id is null or c.agent_id = p_agent_id)
  ),
  turnos as (
    select (select count(*) from jobs_de_turno) as turnos,
           coalesce(sum(c.cost_cents), 0) as custo_dos_turnos_cents
      from public.llm_calls c
      join jobs_de_turno t on t.job_id = c.job_id
     where c.organization_id = p_org
       and c.created_at >= p_desde
       and c.created_at <= p_ate
  ),
  agregado as (
    select grouping(dia) as sem_dia,
           grouping(purpose) as sem_purpose,
           dia,
           purpose,
           count(*) as chamadas,
           coalesce(sum(cost_cents), 0) as custo_cents,
           coalesce(sum(input_tokens), 0) as input_tokens,
           coalesce(sum(output_tokens), 0) as output_tokens,
           coalesce(sum(cache_read_tokens), 0) as cache_read_tokens,
           -- A régua do cache elegível (#4362). O mesmo corte da razão do run e
           -- do aviso (`lib/ai/cache-de-prompt.ts`, MIN_TOKENS_DE_ENTRADA_PARA_CACHE):
           -- o provedor não guarda prefixo abaixo de 1.024 tokens de entrada, então
           -- essas chamadas não podem entrar no denominador da taxa.
           count(*) filter (where input_tokens >= 1024) as chamadas_cacheaveis,
           coalesce(sum(input_tokens) filter (where input_tokens >= 1024), 0) as input_tokens_cacheaveis,
           coalesce(sum(cache_read_tokens) filter (where input_tokens >= 1024), 0) as cache_read_tokens_cacheaveis,
           coalesce(sum(cache_write_tokens), 0) as cache_write_tokens,
           coalesce(percentile_disc(0.5) within group (order by latency_ms) filter (where latency_ms > 0), 0) as p50_latency_ms,
           coalesce(percentile_disc(0.95) within group (order by latency_ms) filter (where latency_ms > 0), 0) as p95_latency_ms
      from chamadas
     group by grouping sets ((dia), (purpose), ())
  ),
  inbounds as (
    select (m.created_at at time zone 'UTC')::date as dia, count(*) as n
      from public.messages m
     where m.organization_id = p_org
       and m.direction = 'inbound'
       and m.created_at >= p_desde
       and m.created_at <= p_ate
     group by 1
  ),
  -- A conta única da passagem. Aqui o fim do período é INCLUSIVO, lá é exclusivo.
  handoffs as (
    select public.fn_passagens_para_pessoa(p_org, p_desde, p_ate + interval '1 millisecond') as conta
  )
  select jsonb_build_object(
    'totais', (select (to_jsonb(a) - 'sem_dia' - 'sem_purpose' - 'dia' - 'purpose') || to_jsonb(tr)
                 from agregado a, turnos tr where a.sem_dia = 1 and a.sem_purpose = 1),
    'dias', coalesce((select jsonb_agg(to_jsonb(a) - 'sem_dia' - 'sem_purpose' - 'purpose' order by a.dia)
                        from agregado a where a.sem_dia = 0), '[]'::jsonb),
    'purposes', coalesce((select jsonb_agg(to_jsonb(a) - 'sem_dia' - 'sem_purpose' - 'dia' order by a.purpose)
                            from agregado a where a.sem_dia = 1 and a.sem_purpose = 0), '[]'::jsonb),
    'inbounds', coalesce((select jsonb_object_agg(i.dia::text, i.n) from inbounds i), '{}'::jsonb),
    'handoffs', (select h.conta -> 'por_dia' from handoffs h),
    'passagens_registro_desde', (select h.conta -> 'registro_desde' from handoffs h)
  );
$$;

comment on function public.fn_uso_de_ia(uuid, timestamptz, timestamptz, uuid, text) is
  'Uso de IA da organização num período, agregado no banco para a tela Uso de IA (/api/v1/ai/usage): totais, por dia (UTC) e por purpose de llm_calls — custo, tokens, cache (com o recorte CACHEÁVEL: chamadas_cacheaveis, input_tokens_cacheaveis e cache_read_tokens_cacheaveis, entrada >= 1.024 tokens — a régua do #4362, única com lib/ai/cache-de-prompt.ts), p50/p95 de latência de UMA chamada, turnos do agente (jobs distintos com agent_turn ou followup_turn ok, sem os filtros de agente/purpose sobre o custo do job) e o custo desses turnos, só nos totais — mais inbounds e passagens para pessoa por dia (fn_passagens_para_pessoa). Devolve jsonb para não passar pelo max_rows do PostgREST. security invoker: a RLS isola; p_org é defesa em profundidade. Não é a régua do teto mensal (fn_gasto_de_ia_do_mes).';

revoke execute on function public.fn_uso_de_ia(uuid, timestamptz, timestamptz, uuid, text)
  from public, anon;
grant  execute on function public.fn_uso_de_ia(uuid, timestamptz, timestamptz, uuid, text)
  to authenticated, service_role;

-- Corpo vigente de `fn_atrito_metrics` (9478), com `pedidos_humano` trocado e a chave nova.
create or replace function public.fn_atrito_metrics(
  p_org uuid,
  p_from timestamptz,
  p_to timestamptz,
  p_abandono_horas int default 72,
  p_repeticao_min float8 default 0.7,
  p_espera_horas int default 4
) returns jsonb
language sql stable
set search_path = public
as $$
  with
  -- DENOMINADOR DEFINITIVO: demandas encerradas na janela. Não mais os casos.
  demandas_j as (
    select d.id, d.agent_case_id, d.aberta_em, d.fechada_em, d.desfecho
      from public.demandas d
     where d.organization_id = p_org
       and d.fechada_em is not null
       and d.fechada_em >= p_from
       and d.fechada_em <  p_to
  ),
  -- Turnos: mensagens de TODAS as conversas da demanda (N:N), dentro da vida
  -- dela. Uma demanda que atravessou dois canais soma os dois.
  turnos as (
    select d.id,
           (select count(*)
              from public.demanda_conversas dc
              join public.messages m
                on m.conversation_id = dc.conversation_id
               and m.organization_id = p_org
               and m.sent_at >= d.aberta_em
               and m.sent_at <  d.fechada_em
             where dc.demanda_id = d.id) as n
      from demandas_j d
  ),
  -- Insistência: só existe onde houve caso. O payload declara o denominador
  -- próprio (`demandas_com_caso`) para o número não ser lido como se fosse
  -- sobre o total.
  insistencia as (
    select avg(c.followup_attempts)::float8 as media,
           max(c.followup_attempts)         as maximo,
           count(*)                         as base
      from demandas_j d
      join public.agent_cases c on c.id = d.agent_case_id
  ),
  humano as (
    select e.case_id, count(*) as intervencoes, min(e.created_at) as primeiro_toque
      from public.agent_case_events e
      join demandas_j d on d.agent_case_id = e.case_id
     where e.organization_id = p_org and e.actor_kind = 'human'
     group by e.case_id
  ),
  espera_fila as (
    select extract(epoch from (h.primeiro_toque - d.aberta_em)) as segundos
      from demandas_j d join humano h on h.case_id = d.agent_case_id
     where h.primeiro_toque > d.aberta_em
  ),
  retrabalho as (
    select count(distinct e.case_id) as n
      from public.agent_case_events e
      join demandas_j d on d.agent_case_id = e.case_id
     where e.organization_id = p_org
       and (e.kind = 'escalated' or e.human_action = 'escalate')
  ),
  abandono as (
    select
      count(*) filter (
        where cv.last_outbound_at >= p_from and cv.last_outbound_at < p_to
          and (cv.last_inbound_at is null or cv.last_outbound_at > cv.last_inbound_at)
          and cv.last_outbound_at < now() - make_interval(hours => p_abandono_horas)
          and cv.status not in ('resolved', 'closed')
      ) as abandonadas,
      count(*) as com_fala_nossa
      from public.conversations cv
     where cv.organization_id = p_org
       and (
         (cv.last_outbound_at >= p_from and cv.last_outbound_at < p_to)
         -- O carimbo prova o último envio. O histórico preserva os envios
         -- anteriores quando um follow-up desloca esse carimbo para outro dia.
         or cv.id in (
           select m.conversation_id
             from public.messages m
            where m.organization_id = p_org and m.direction = 'outbound'
              and m.status in ('sent', 'delivered', 'read')
              and m.sent_at >= p_from and m.sent_at < p_to
         )
       )
  ),
  -- INVARIANTE 4, agora VERIFICÁVEL: demanda aberta sem próximo passo é o
  -- vazamento que a doutrina proíbe. Antes da 0119 isto não era enumerável.
  sem_proximo_passo as (
    select count(*) as n
      from public.demandas d
     where d.organization_id = p_org
       and d.fechada_em is null
       and d.proximo_passo is null
  ),
  demandas_abertas as (
    select count(*) as n from public.demandas d
     where d.organization_id = p_org and d.fechada_em is null
  ),
  inbounds as (
    select m.conversation_id, m.sent_at, m.body,
           lag(m.body)    over (partition by m.conversation_id order by m.sent_at) as body_anterior,
           lag(m.sent_at) over (partition by m.conversation_id order by m.sent_at) as sent_at_anterior
      from public.messages m
     where m.organization_id = p_org and m.direction = 'inbound' and m.body is not null
       and m.sent_at >= p_from and m.sent_at < p_to
  ),
  repeticao as (
    select
      count(*) filter (
        where i.body_anterior is not null
          and exists (select 1 from public.messages o
                       where o.organization_id = p_org and o.conversation_id = i.conversation_id
                         and o.direction = 'outbound'
                         and o.sent_at > i.sent_at_anterior and o.sent_at < i.sent_at)
          and public.fn_atrito_jaccard(i.body, i.body_anterior) >= p_repeticao_min
      ) as repetidas,
      count(*) filter (
        where i.body_anterior is not null
          and exists (select 1 from public.messages o
                       where o.organization_id = p_org and o.conversation_id = i.conversation_id
                         and o.direction = 'outbound'
                         and o.sent_at > i.sent_at_anterior and o.sent_at < i.sent_at)
      ) as com_resposta_no_meio
      from inbounds i
  ),
  espera_calada as (
    select count(*) filter (where prox.espera_s > p_espera_horas * 3600) as caladas,
           count(*) as com_resposta,
           percentile_cont(0.9) within group (order by prox.espera_s) as p90_s
      from (
        select extract(epoch from (
                 (select min(o.sent_at) from public.messages o
                   where o.organization_id = p_org and o.conversation_id = m.conversation_id
                     and o.direction = 'outbound' and o.sent_at > m.sent_at) - m.sent_at)) as espera_s
          from public.messages m
         where m.organization_id = p_org and m.direction = 'inbound'
           and m.sent_at >= p_from and m.sent_at < p_to
      ) prox
     where prox.espera_s is not null
  ),
  envios as (
    select count(*) filter (where m.sent_via = 'ai')              as por_ia,
           count(*) filter (where m.sent_via = 'automation')      as por_automacao,
           count(*) filter (where m.sent_via = 'system')          as por_integracao,
           count(*) filter (where m.sent_via = 'user')            as por_humano_no_sistema,
           count(*) filter (where m.sent_via = 'external_device') as por_humano_fora
      from public.messages m
     where m.organization_id = p_org and m.direction = 'outbound'
       and m.sent_at >= p_from and m.sent_at < p_to
  ),
  vetos as (
    select count(*) filter (where t.vetoed_gate is not null) as vetados,
           count(distinct t.job_id) as execucoes
      from public.before_send_traces t
     where t.organization_id = p_org and t.created_at >= p_from and t.created_at < p_to
  ),
  descadastros as (
    select count(*) as n from public.contacts c
     where c.organization_id = p_org and c.blocked_at is not null
       and c.blocked_at >= p_from and c.blocked_at < p_to
  ),
  pedidos_humano as (
    select public.fn_passagens_para_pessoa(p_org, p_from, p_to) as conta
  ),
  -- ─── O LAÇO DE RETORNO DA PASSAGEM (migration 0294) ──────────────────────
  -- A pergunta que mede se o briefing serviu para alguma coisa: DEPOIS de a IA
  -- passar a conversa, o cliente precisou repetir o que já tinha dito? Se o
  -- contexto chegou a quem assumiu, a repetição cai; se não chegou, ela não
  -- muda — e a feature é decoração.
  --
  -- A RÉGUA, escrita para o número não envelhecer:
  --   · limiar         = `p_repeticao_min` (0.7), o MESMO do índice de
  --                      repergunta — dois limiares para o mesmo fenômeno
  --                      fariam dois números incomparáveis na mesma tela;
  --   · janela         = 24 h depois da passagem. Mais que isso já é outra
  --                      conversa; menos deixaria de fora o atendente que
  --                      assumiu no dia seguinte;
  --   · denominador    = passagens em que o cliente VOLTOU A FALAR. Sem fala
  --                      nova não há repetição a medir, e contá-las como "não
  --                      repetiu" inflaria o número para o lado bonito. É a
  --                      mesma regra de `lib/metrics/atrito.ts`: ausência de
  --                      dado é `null`, nunca `0` — e é a razão de as DUAS
  --                      chaves saírem daqui (numerador e denominador), em vez
  --                      de uma razão já calculada.
  repeticao_pos_passagem as (
    select count(*) filter (where r.repetiu) as repetidas,
           count(*)                          as medidas
      from (
        select p.id,
               exists (
                 select 1
                   from public.messages depois
                   join public.messages antes
                     on antes.organization_id = depois.organization_id
                    and antes.conversation_id = depois.conversation_id
                    and antes.direction = 'inbound'
                    and antes.body is not null
                    and antes.sent_at < p.criado_em
                  where depois.organization_id = p.organization_id
                    and depois.conversation_id = p.conversation_id
                    and depois.direction = 'inbound'
                    and depois.body is not null
                    and depois.sent_at > p.criado_em
                    and depois.sent_at < p.criado_em + interval '24 hours'
                    and public.fn_atrito_jaccard(depois.body, antes.body) >= p_repeticao_min
               ) as repetiu
          from public.passagens_de_atendimento p
         where p.organization_id = p_org
           and p.criado_em >= p_from and p.criado_em < p_to
           and exists (
             select 1 from public.messages m
              where m.organization_id = p.organization_id
                and m.conversation_id = p.conversation_id
                and m.direction = 'inbound'
                and m.body is not null
                and m.sent_at > p.criado_em
                and m.sent_at < p.criado_em + interval '24 hours'
           )
      ) r
  ),
  eficiencia as (
    select count(*) filter (where status = 'won')  as ganhos,
           count(*) filter (
             where status = 'lost'
               -- A transferência entre funis não é perda comercial (migration 0266).
               and coalesce(lost_reason, '') <> 'moved_to_another_pipeline'
           ) as perdidos
      from public.crm_leads
     where organization_id = p_org and status in ('won', 'lost')
       and closed_at >= p_from and closed_at < p_to
  )
  select jsonb_build_object(
    'escopo', jsonb_build_object(
      'demandas',            (select count(*) from demandas_j),
      'demandas_com_caso',   (select base from insistencia),
      'demandas_abertas',    (select n from demandas_abertas),
      'de', p_from, 'ate', p_to,
      'abandono_horas', p_abandono_horas,
      'repeticao_min',  p_repeticao_min,
      'espera_horas',   p_espera_horas,
      -- Marca a régua do denominador: quem comparar dois períodos precisa saber
      -- se foram medidos sobre casos ou sobre demandas.
      'denominador', 'demandas'
    ),
    'cliente', jsonb_build_object(
      'turnos_p50',        (select percentile_cont(0.5) within group (order by n) from turnos),
      'turnos_p90',        (select percentile_cont(0.9) within group (order by n) from turnos),
      'insistencia_media', (select media  from insistencia),
      'insistencia_max',   (select maximo from insistencia),
      'pedidos_de_humano', (select conta -> 'total' from pedidos_humano),
      'passagens_registro_desde', (select conta -> 'registro_desde' from pedidos_humano),
      'descadastros',      (select n from descadastros),
      'abandonos',         (select abandonadas   from abandono),
      'conversas_com_fala_nossa', (select com_fala_nossa from abandono),
      'reperguntas',              (select repetidas            from repeticao),
      'perguntas_com_resposta',   (select com_resposta_no_meio from repeticao),
      'esperas_caladas',          (select caladas      from espera_calada),
      'esperas_medidas',          (select com_resposta from espera_calada),
      'espera_resposta_p90_s',    (select p90_s        from espera_calada),
      -- As duas chaves do laço da passagem (0294). Numerador e denominador
      -- SEPARADOS de propósito: a razão é calculada na borda, que é onde
      -- mora a regra de devolver `null` quando o denominador é zero.
      'repeticao_pos_passagem',   (select repetidas from repeticao_pos_passagem),
      'passagens_medidas',        (select medidas   from repeticao_pos_passagem)
    ),
    'empresa', jsonb_build_object(
      'intervencoes_por_demanda', (select avg(coalesce(h.intervencoes, 0))::float8
                                     from demandas_j d left join humano h on h.case_id = d.agent_case_id),
      'espera_humana_p50_s',      (select percentile_cont(0.5) within group (order by segundos) from espera_fila),
      'espera_humana_p90_s',      (select percentile_cont(0.9) within group (order by segundos) from espera_fila),
      'retrabalho',               (select n from retrabalho),
      'vetos',                    (select vetados  from vetos),
      'execucoes_medidas',        (select execucoes from vetos),
      'envios_por_ia',            (select por_ia                from envios),
      'envios_por_automacao',     (select por_automacao         from envios),
      'envios_por_integracao',    (select por_integracao        from envios),
      'envios_humano_no_sistema', (select por_humano_no_sistema from envios),
      'envios_humano_fora',       (select por_humano_fora       from envios),
      -- O invariante 4 vira NÚMERO na tela: demanda aberta sem próximo passo é
      -- vazamento, e vazamento invisível é o que a doutrina inteira combate.
      'demandas_sem_proximo_passo', (select n from sem_proximo_passo)
    ),
    'eficiencia', jsonb_build_object(
      'ganhos',   (select ganhos   from eficiencia),
      'perdidos', (select perdidos from eficiencia)
    )
  );
$$;

revoke execute on function public.fn_atrito_metrics(uuid, timestamptz, timestamptz, int, float8, int)
  from public, anon;
grant  execute on function public.fn_atrito_metrics(uuid, timestamptz, timestamptz, int, float8, int)
  to authenticated, service_role;

notify pgrst, 'reload schema';
