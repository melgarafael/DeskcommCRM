-- manifest: fn_attendant_metrics separa o ganho do atendente do ganho do agente de IA (#4918)
--
-- ─── O defeito (issue #4918, parte a) ─────────────────────────────────────────
--
-- «Performance por atendente» só listava pessoas: o `lead_agg` exigia
-- `owner_user_id is not null`, então o negócio do qual o AGENTE é dono
-- (`owner_kind = 'ai'`, `owner_user_id` nulo pelo CHECK de coerência) e o negócio
-- sem dono nenhum não entravam em conta nenhuma. O ganho que o agente fechou
-- desaparecia justamente da tela feita para medi-lo, e o ganho em que o agente
-- trabalhou a conversa aparecia como se fosse trabalho só do humano.
--
-- ─── A regra de atribuição, escrita ──────────────────────────────────────────
--
--   1. QUEM FECHOU é o dono do negócio no fechamento. Dono humano → a linha do
--      atendente (`won`, como sempre). Dono agente → `ai_agents`, por agente.
--      Sem dono nenhum → `no_owner`, balde declarado.
--   2. A PARTICIPAÇÃO do agente no ganho do humano é medida por dado, não por
--      semelhança: `won_with_agent` conta os ganhos do atendente cujo CONTATO tem
--      turno CONCLUÍDO e real (não prévia) de agente (`agent_turn_traces.status =
--      'completed'`, `is_dry_run = false`)
--      anterior ao `closed_at`. É SUBSET de `won`, então a parte "com agente" e a
--      "só humana" somam o MESMO `won` de antes — a métrica antiga não se move.
--   3. NÃO SE INVENTA ATRIBUIÇÃO. `crm_leads` não guarda a conversa: o vínculo
--      disponível é o `contact_id`, e um contato pode ter sido atendido por mais de
--      uma pessoa. Ratear o ganho do agente entre atendentes seria número
--      inventado, então ele fica no balde do AGENTE. Sem turno registrado
--      (`agent_turn_traces` é escrita de melhor-esforço e sofre expurgo pelo prazo
--      de retenção), `won_with_agent` é 0 — ausência de dado nunca vira carimbo.
--   4. `p_owner` continua significando "deste atendente": com ele, `ai_agents` e
--      `no_owner` saem vazios/zerados, porque não são de nenhum humano em
--      particular. `p_excluir_etiqueta` não recorta negócio (a etiqueta é do
--      contato e o recorte existente é de CONVERSA) — nada muda aí.
--
-- ─── Escopo e permissão ──────────────────────────────────────────────────────
--
-- Continua `SECURITY INVOKER`: com o client de sessão a RLS de `crm_leads`
-- (`fn_can_view_lead`) e de `agent_turn_traces` (tenant isolation) recorta
-- sozinha. O `exists` do turno só ANOTA negócio que o chamador já enxerga — não
-- cria linha nem expõe contagem de contato alheio — e exige a mesma organização
-- do negócio, então o isolamento entre organizações é o de antes.
--
-- O índice novo é o do `exists` por contato; sem ele o predicado varreria a
-- tabela de traços uma vez por negócio da janela.
--
-- Todo campo é ADITIVO: nenhuma coluna existente muda de nome nem de significado,
-- e a soma de `won` dos atendentes é exatamente a de antes.

create index if not exists idx_agent_turn_traces_org_contact
  on public.agent_turn_traces (organization_id, contact_id, created_at)
  where contact_id is not null;

-- A assinatura de 4 argumentos saiu na 0754; o `drop` fica para uma instalação
-- que tenha pulado aquela migration e chegue aqui com as duas vivas (a chamada
-- posicional de 4 argumentos ficaria ambígua).
drop function if exists public.fn_attendant_metrics(uuid, timestamptz, timestamptz, uuid);

create or replace function public.fn_attendant_metrics(
  p_org uuid,
  p_from timestamptz,
  p_to timestamptz,
  p_owner uuid default null,
  -- (0754) A etiqueta do contato que SAI da conta das conversas. `null` = sem recorte.
  p_excluir_etiqueta text default null
) returns jsonb
language sql stable
set search_path = public
as $$
  with
  -- ─── #3212: o recorte por ETIQUETA DO CONTATO ───────────────────────────
  --
  -- «Quanto tempo o fornecedor segura o atendimento» não tinha resposta: não havia como
  -- tirar da régua as conversas de um contato que carrega uma etiqueta. As etiquetas
  -- existem em `contacts.tags` (0033/0034, com índice GIN) e NENHUMA métrica as lia.
  --
  -- O recorte é do CONTATO e vale para as três contas de CONVERSA — a contagem
  -- (`conversations_handled`), a média e a mediana. `won`/`lost` são NEGÓCIOS e
  -- `calls_answered` é LIGAÇÃO: nenhum dos dois é conversa de contato, e nenhum é tocado.
  --
  -- A comparação normaliza os DOIS lados com `lower(btrim(...))`: etiqueta é texto que o
  -- operador digita (`Fornecedor ` e `fornecedor` são a mesma), e é a MESMA normalização de
  -- `contatoCarregaEtiqueta()` em `lib/metrics/mediana-e-recorte-por-etiqueta.ts` — o par
  -- TS×SQL é comparado lado a lado em `tests/invariants/mediana-e-recorte-por-etiqueta.test.ts`.
  contatos_excluidos as (
    select ct.id
    from public.contacts ct
    where p_excluir_etiqueta is not null
      and ct.organization_id = p_org
      and exists (
        select 1
        from unnest(coalesce(ct.tags, '{}'::text[])) as t
        where lower(btrim(t)) = lower(btrim(p_excluir_etiqueta))
      )
  ),
  -- ETIQUETA NÃO INFORMADA NÃO RECORTA: `p_excluir_etiqueta` nulo esvazia o conjunto acima e
  -- este total sai 0 — a resposta DECLARA o que foi tirado, e «nada» é resposta legítima.
  conversas_excluidas as (
    select count(*) as total
    from public.conversations c
    where c.organization_id = p_org
      and c.assigned_to_user_id is not null
      and c.assigned_at >= p_from and c.assigned_at < p_to
      and (p_owner is null or c.assigned_to_user_id = p_owner)
      and exists (select 1 from contatos_excluidos e where e.id = c.contact_id)
  ),
  lead_agg as (
    select
      l.owner_user_id as user_id,
      count(*) filter (where l.status = 'won')  as won,
      count(*) filter (
        where l.status = 'lost'
          -- A transferência entre funis não é perda comercial (migration 0266).
          and coalesce(l.lost_reason, '') <> 'moved_to_another_pipeline'
      ) as lost,
      -- (4918) Dos ganhos DESTE atendente, quantos tiveram turno CONCLUÍDO do
      -- agente de IA no contato antes do fechamento. É SUBSET de `won`: a parte
      -- "com agente" e a "só humana" somam o MESMO `won` de antes, então a
      -- métrica antiga não se move. Sem turno registrado o número é 0 —
      -- `agent_turn_traces` é escrita de melhor-esforço e sofre expurgo por
      -- retenção: ausência de dado NÃO vira carimbo de agente.
      count(*) filter (
        where l.status = 'won'
          and exists (
            select 1
            from public.agent_turn_traces t
            where t.organization_id = l.organization_id
              and t.contact_id = l.contact_id
              and t.status = 'completed'
              -- A PRÉVIA («Sugerir resposta», `runAgentPreview`) grava turno
              -- `completed` sobre o contato real sem falar com ele: não é
              -- participação do agente no ganho.
              and t.is_dry_run = false
              and t.created_at < l.closed_at
          )
      ) as won_with_agent
    from public.crm_leads l
    where l.organization_id = p_org
      and l.status in ('won', 'lost')
      and l.closed_at >= p_from and l.closed_at < p_to
      and l.owner_user_id is not null
      and (p_owner is null or l.owner_user_id = p_owner)
    group by l.owner_user_id
  ),
  -- ─── (4918) quem fechou: o agente, ou ninguém ──────────────────────────────
  --
  -- `lead_agg` só enxerga dono HUMANO. O negócio do qual o AGENTE é dono
  -- (`owner_kind = 'ai'`, com `owner_user_id` nulo pelo CHECK de coerência) e o
  -- negócio sem dono nenhum não entravam em conta nenhuma: o ganho que o agente
  -- fechou desaparecia justamente da tela feita para medi-lo.
  --
  -- Aqui os dois ganham balde DECLARADO, sem rateio: não há dado que ligue o
  -- negócio a um atendente humano (`crm_leads` não guarda conversa; o vínculo é
  -- o `contact_id`, e um contato pode ter sido atendido por mais de uma pessoa),
  -- e atribuir por semelhança seria inventar número. Com `p_owner` — "deste
  -- atendente" — os dois saem ZERADOS, porque não são de nenhum humano em
  -- particular.
  agent_lead_agg as (
    select
      owner_agent_id as agent_id,
      count(*) filter (where status = 'won') as won,
      count(*) filter (
        where status = 'lost'
          and coalesce(lost_reason, '') <> 'moved_to_another_pipeline'
      ) as lost
    from public.crm_leads
    where organization_id = p_org
      and status in ('won', 'lost')
      and closed_at >= p_from and closed_at < p_to
      and owner_agent_id is not null
      and p_owner is null
    group by owner_agent_id
  ),
  -- (4918) fechado sem dono NENHUM (nem humano, nem agente): existe, e a tela
  -- precisa poder dizer que existe.
  sem_dono as (
    select
      count(*) filter (where status = 'won') as won,
      count(*) filter (
        where status = 'lost'
          and coalesce(lost_reason, '') <> 'moved_to_another_pipeline'
      ) as lost
    from public.crm_leads
    where organization_id = p_org
      and status in ('won', 'lost')
      and closed_at >= p_from and closed_at < p_to
      and owner_user_id is null
      and owner_agent_id is null
      and p_owner is null
  ),
  conv_agg as (
    select
      assigned_to_user_id as user_id,
      count(*) as conversations_handled
    from public.conversations
    where organization_id = p_org
      and assigned_to_user_id is not null
      and assigned_at >= p_from and assigned_at < p_to
      and (p_owner is null or assigned_to_user_id = p_owner)
      -- (0754) conversa cujo CONTATO carrega a etiqueta pedida sai da conta.
      and not exists (select 1 from contatos_excluidos e where e.id = contact_id)
    group by assigned_to_user_id
  ),
  -- (0235) Chamada de voz ATENDIDA conta como trabalho.
  --
  -- Quem passa o dia ao telefone tinha produtividade zero nesta função: ela
  -- lia negócios fechados, conversas atribuídas e primeira resposta por
  -- MENSAGEM, e nenhuma das três enxerga uma ligação.
  --
  -- `owner_user_id` é quem esteve NA LINHA (a rota de atender grava; a ponte de
  -- eventos confirma pelo `owner` do upstream) — e não `created_by`, que só
  -- existe na chamada iniciada pelo CRM e diria zero para toda ligação
  -- recebida. `answered_at is not null` é o que separa trabalho de telefone
  -- tocando.
  voice_agg as (
    select
      owner_user_id as user_id,
      count(*) as calls_answered,
      coalesce(sum(duration_ms), 0)::bigint as call_ms
    from public.voice_calls
    where organization_id = p_org
      and owner_user_id is not null
      and answered_at is not null
      and answered_at >= p_from and answered_at < p_to
      and (p_owner is null or owner_user_id = p_owner)
    group by owner_user_id
  ),
  -- ─── #2514: o recorte ANTES do lateral, não depois dele ────────────────────
  --
  -- O `ttfr` media a 1ª resposta humana de TODA conversa atribuída da
  -- organização: o `cross join lateral` rodava uma vez por conversa e a janela
  -- só entrava no filtro do agregado. 1 dia e 90 dias faziam o mesmo trabalho
  -- (medido: 13,9 s contra 15,8 s), e o dashboard chama isso com janela curta a
  -- cada visita.
  --
  -- O candidato é EXATO, não uma margem: a média só pode nascer de conversa cuja
  -- 1ª resposta humana cai na janela (`fr.first_human_out >= p_from and <
  -- p_to`, predicado que já existia), e toda conversa assim tem UMA mensagem
  -- humana de saída na janela — é justamente ela a 1ª. O que
  -- `ttfr_candidatas` deixa de fora não passava daquele filtro de qualquer
  -- forma: não era contagem, não era vazamento, só pagava o lateral.
  --
  -- O custo do candidato acompanha a JANELA: `idx_messages_org_direction_sent`
  -- (0133) cobre o predicado inteiro, `(organization_id, direction, sent_at)`.
  ttfr_candidatas as (
    select distinct m.conversation_id
    from public.messages m
    where m.organization_id = p_org
      and m.direction = 'outbound'
      and m.sent_by_user_id is not null
      and m.sent_at >= p_from
      and m.sent_at < p_to
  ),
  ttfr as (
    select
      c.assigned_to_user_id as user_id,
      avg(extract(epoch from (fr.first_human_out - fr.first_in))) as avg_first_response_seconds,
      -- (0754) MEDIANA da 1ª resposta: o valor do MEIO da amostra ordenada (com
      -- tamanho par, `percentile_cont(0.5)` interpola os dois do meio — o mesmo de
      -- `mediana()` em `lib/metrics/mediana-e-recorte-por-etiqueta.ts`). Grupo sem
      -- par válido não existe no agregado e o campo sai `null` (não medida), NUNCA 0.
      percentile_cont(0.5) within group (
        order by extract(epoch from (fr.first_human_out - fr.first_in))
      ) as median_first_response_seconds
    from public.conversations c
    -- A linha de fora do candidato nunca entrou na média; ela só existia para
    -- ser varrida. O lateral e o filtro de baixo estão INTACTOS.
    join ttfr_candidatas k on k.conversation_id = c.id
    cross join lateral (
      select
        min(m.sent_at) filter (where m.direction = 'inbound') as first_in,
        min(m.sent_at) filter (
          where m.direction = 'outbound' and m.sent_by_user_id is not null
        ) as first_human_out
      from public.messages m
      where m.conversation_id = c.id
    ) fr
    where c.organization_id = p_org
      and c.assigned_to_user_id is not null
      and (p_owner is null or c.assigned_to_user_id = p_owner)
      -- (0754) o MESMO recorte do `conv_agg`: média e mediana nascem do mesmo conjunto,
      -- para uma nunca divergir da outra.
      and not exists (select 1 from contatos_excluidos e where e.id = c.contact_id)
      and fr.first_in is not null
      and fr.first_human_out is not null
      and fr.first_human_out > fr.first_in
      and fr.first_human_out >= p_from and fr.first_human_out < p_to
    group by c.assigned_to_user_id
  ),
  attendant_ids as (
    select user_id from lead_agg
    union select user_id from conv_agg
    union select user_id from ttfr
    union select user_id from voice_agg
  )
  select jsonb_build_object(
    -- (0754) a etiqueta QUE FOI USADA e o total de conversas que ela tirou da conta
    -- vêm declarados na resposta: recorte sem número declarado vira número torto.
    'excluded_tag', p_excluir_etiqueta,
    'excluded_conversations', (select total from conversas_excluidas),
    'funnel', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'stage_id', s.id,
          'stage_name', s.name,
          'position', s.position,
          'count', coalesce(l.cnt, 0)
        ) order by s.position, s.name
      )
      from public.crm_stages s
      left join (
        select stage_id, count(*) as cnt
        from public.crm_leads
        where organization_id = p_org
          and status = 'open'
          and (p_owner is null or owner_user_id = p_owner)
        group by stage_id
      ) l on l.stage_id = s.id
      where s.organization_id = p_org
        and s.is_archived = false
    ), '[]'::jsonb),
    'attendants', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'user_id', a.user_id,
          'won', coalesce(la.won, 0),
          'lost', coalesce(la.lost, 0),
          -- (4918) dos ganhos acima, quantos tiveram o agente de IA na conversa do
          -- contato antes do fechamento. Nunca maior que `won` (é subset dele).
          'won_with_agent', coalesce(la.won_with_agent, 0),
          'conversations_handled', coalesce(ca.conversations_handled, 0),
          'avg_first_response_seconds', tf.avg_first_response_seconds,
          'median_first_response_seconds', tf.median_first_response_seconds,
          'calls_answered', coalesce(va.calls_answered, 0),
          'call_seconds', (coalesce(va.call_ms, 0) / 1000)::bigint
        ) order by coalesce(la.won, 0) desc, a.user_id
      )
      from attendant_ids a
      left join lead_agg la on la.user_id = a.user_id
      left join conv_agg ca on ca.user_id = a.user_id
      left join ttfr tf on tf.user_id = a.user_id
      left join voice_agg va on va.user_id = a.user_id
    ), '[]'::jsonb),
    -- (4918) o ganho do AGENTE de IA, por agente. Antes ficava de fora inteiro
    -- (o `lead_agg` exige dono humano); agora tem nome, número e lugar.
    'ai_agents', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'agent_id', ag.agent_id,
          'won', ag.won,
          'lost', ag.lost
        ) order by ag.won desc, ag.agent_id
      )
      from agent_lead_agg ag
    ), '[]'::jsonb),
    -- (4918) fechado sem dono NENHUM: declarado, nunca silêncio. O balde existe
    -- para que a soma das partes feche com o total de ganhos da organização.
    'no_owner', jsonb_build_object(
      'won', (select won from sem_dono),
      'lost', (select lost from sem_dono)
    )
  );
$$;
-- SECURITY INVOKER não é coberta pela VARREDURA anon da 0116 (que só olha definer), e a
-- função é nova: sem isto ela nasceria com o EXECUTE default de PUBLIC (e de anon, que o
-- ALTER DEFAULT PRIVILEGES do dump grava no catálogo).
revoke all on function public.fn_attendant_metrics(uuid, timestamptz, timestamptz, uuid, text)
  from public, anon;
grant execute on function public.fn_attendant_metrics(uuid, timestamptz, timestamptz, uuid, text)
  to authenticated, service_role;
