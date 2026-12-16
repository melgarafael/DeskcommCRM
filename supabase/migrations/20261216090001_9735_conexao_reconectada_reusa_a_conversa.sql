-- manifest: **O número reconectado por outra conexão REUSA a conversa que já existe, em vez de abrir uma nova — e a conexão nova herda agente, regra de distribuição e pré-go-live (#4013).** `conversations` é única por `(organization_id, contact_id, channel_session_id)`: quando o mesmo telefone volta por OUTRA conexão (a empresa trocou a API oficial pelo QR, ou abriu uma conexão nova para o mesmo aparelho), cada cliente ganhava conversa nova — medido numa instalação real (02/11/2026): o mesmo telefone em três conexões (25 + 7 + 1 conversas) e um cliente com três conversas com o mesmo vendedor, com a IA respondendo diferente conforme a conexão por onde ele escrevia. A conversa É o thread com aquele contato NAQUELE número (a doutrina da #3483): conexão nova do MESMO telefone não é outro número. Agora `fn_upsert_wa_conversation`, antes de criar, procura a conversa do par numa conexão que SAIU DO AR (`status <> 'WORKING'`) do MESMO telefone canônico (`fn_telefone_canonico`) e MUDA essa linha para a conexão nova — um campo, na mesma transação; o dono, o status e o histórico ficam (as mensagens guardam a conexão por onde passaram, de propósito), e `provider_conversation_id` é zerado (é a thread do provider ANTERIOR, como na #3642). A configuração acompanha o número: agente publicado (`conversations.active_ai_agent_id` + vínculo versão↔número em `ai_agent_version_channels`, 0665), regra de distribuição (`channel_routing_policies` + responsibles) e pré-go-live (`channel_sessions.metadata.ai_gate/ai_gate_mode/ai_test_phone_numbers`), só o que falta na conexão nova. A regra é estreita de propósito: telefone diferente, as duas conexões no ar, contato que já tem conversa na conexão nova, outra organização, grupo e origem sem telefone declarado continuam abrindo conversa nova como hoje. `create or replace` em `fn_upsert_wa_conversation` (mesma aridade, corpo VIGENTE da 9732 preservado — leitura primeiro, sem `do update set updated_at`, canal da conversa tirado da conexão, #4415/#5219) + três funções novas; sem tabela, coluna, policy ou dado novo, e nenhuma conversa apagada ou fundida.
-- 9735 — o número reconectado reusa a conversa, e a conexão nova herda a configuração (#4013)
--
-- ⚠️ A ORDEM IMPORTA, e é o motivo de esta migration ser 9735: as 9315, 9347,
-- 9664 e 9732 também fazem `create or replace` em `fn_upsert_wa_conversation`.
-- Uma migration numerada antes delas teria o reuso e a herança APAGADOS pela
-- última — o corpo abaixo é o da 9732 (leitura primeiro, sem `do update set
-- updated_at`, e o canal da conversa tirado da conexão, #4415) com o reuso e a
-- herança no ramo de INSERT.
--
-- ─── O defeito ──────────────────────────────────────────────────────────────
--
-- A troca de VENDEDOR já tinha tratamento (`fn_conversa_que_continua`, 9054). A
-- troca de CONEXÃO do mesmo telefone não tinha: a conversa nova nascia numa
-- conexão que nunca foi configurada — sem agente (`ai_agent_versions.
-- channel_session_id` aponta para a antiga), sem `channel_routing_policies` e em
-- pré-go-live, que é o estado de FÁBRICA de `channel_sessions.metadata`. O
-- cliente aparecia três vezes com o mesmo vendedor e a IA se comportava de três
-- formas conforme a conexão por onde ele escrevia.
--
-- ─── As duas metades ────────────────────────────────────────────────────────
--
-- 1. REUSAR: a mensagem que chega pela conexão nova não cria conversa nova. A
--    conversa da conexão antiga MUDA de conexão (um campo) — é o mesmo cliente,
--    o mesmo número, o mesmo thread. Nada é fundido, nada é migrado entre
--    sessões, nada é apagado, e o dono/fila não são tocados.
-- 2. HERDAR: a conexão nova recebe a CONFIGURAÇÃO da conexão de origem — quem
--    atende o número, para quem ele distribui, a IA está liberada? Só o que
--    falta nela; conexão já configurada não é sobrescrita.
--
-- ─── A régua da troca de conexão ────────────────────────────────────────────
--
-- Duas condições, e as duas nasceram de medição do que uma versão anterior
-- deixava passar:
--
--   * a conexão de origem SAIU DO AR (`status <> 'WORKING'`). Quem está no ar é
--     dono da própria configuração — é assim que duas conexões de números
--     diferentes, ambas no ar, continuam independentes;
--   * as DUAS declaram telefone e ele é o MESMO número canônico
--     (`fn_telefone_canonico`: dígitos + nono dígito do celular BR). Telefone
--     diferente é outro número; origem sem telefone é um número que não se pode
--     provar — nos dois casos a conversa nova nasce como hoje.
--
-- O índice `channel_sessions_phone_per_org_unique` (0107, parcial em
-- `archived_at is null`) já garante que dois canais ATIVOS da mesma organização
-- não dividem um número: na prática a origem arquivada é o caso medido, e é
-- exatamente ele que o `status`/telefone descrevem.
--
-- ─── O que NÃO muda, e é de propósito ───────────────────────────────────────
--
-- Mensagem não é evento de configuração: a conversa que JÁ existe (inclusive a
-- que acabou de ser reusada) não é reconfigurada por mensagem nova — só a que
-- nasce herda. Nenhuma conversa é apagada ou fundida, nenhum dono ou fila é
-- criado, nenhuma régua de distribuição é alterada, e o cliente com conversas em
-- DUAS conexões coexistentes (as duas no ar) continua com uma por conexão: são
-- dois números da empresa, não uma troca.
--
-- Idempotente por construção: a busca da conversa a reusar exige que o par ainda
-- não exista na conexão nova (o upsert já devolveu cedo se existisse), cada peça
-- da configuração só é gravada quando falta (`active_ai_agent_id` nulo, sessão
-- sem policy, sessão no estado de fábrica do pré-go-live) e o vínculo
-- versão↔número entra com `on conflict do nothing`. Rodar duas vezes não muda o
-- resultado.

-- ─── a configuração da sessão, numa função só ───────────────────────────────
-- As três peças que moram na CONEXÃO (não na conversa): a versão que atende o
-- número, a regra de distribuição e o pré-go-live. Uma função só porque DUAS
-- peças precisam delas: a herança da conversa que NASCE (que descobre a origem
-- pela busca do contato) e o reuso (que já sabe qual é a conexão de origem — é
-- a da conversa que acabou de mudar de conexão). Duas cópias divergiriam.
create or replace function public.fn_conexao_nova_copia_a_sessao(
  p_organization_id uuid,
  p_conversation_id uuid,
  p_sessao_origem uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_conversa        public.conversations;
  v_sessao_nova     public.channel_sessions;
  v_sessao_origem   public.channel_sessions;
  v_versao          uuid;
  v_politica        uuid;
  v_nova_politica   uuid;
  v_meta_nova       jsonb;
  v_meta_origem     jsonb;
  v_heranca         jsonb;
  v_atual           jsonb;
  v_ligou           boolean := false;
  v_herdou_politica boolean := false;
  v_herdou_pre      boolean := false;
begin
  select c.* into v_conversa
    from public.conversations c
   where c.id = p_conversation_id
     and c.organization_id = p_organization_id;

  if not found or v_conversa.is_group then
    return jsonb_build_object('aplicado', false, 'motivo', 'conversa_inexistente_ou_grupo');
  end if;

  select cs.* into v_sessao_nova
    from public.channel_sessions cs
   where cs.organization_id = v_conversa.organization_id
     and cs.id = v_conversa.channel_session_id;

  if v_sessao_nova.id is null then
    return jsonb_build_object('aplicado', false, 'motivo', 'sessao_nova_inexistente');
  end if;

  select cs.* into v_sessao_origem
    from public.channel_sessions cs
   where cs.organization_id = v_conversa.organization_id
     and cs.id = p_sessao_origem;

  if not found then
    return jsonb_build_object('aplicado', false, 'motivo', 'sessao_de_origem_inexistente');
  end if;

  if v_sessao_nova.id = v_sessao_origem.id then
    return jsonb_build_object('aplicado', false, 'motivo', 'mesma_sessao');
  end if;

  -- ─── 1. a versão que atende o número ──────────────────────────────────────
  -- Só quando a conexão nova NÃO tem agente próprio: versão publicada apontando
  -- para ela, ou vínculo versão↔número DA VERSÃO PUBLICADA VIGENTE. Vínculo de
  -- versão já substituída (herança anterior à republicação) não conta: a
  -- conexão não está configurada enquanto a versão que atende o número hoje não
  -- estiver ligada a ela.
  if not exists (
       select 1
         from public.ai_agents a0
         join public.ai_agent_versions v0
           on v0.organization_id = a0.organization_id and v0.id = a0.published_version_id
        where a0.organization_id = p_organization_id
          and a0.archived_at is null
          and v0.status = 'published'
          and v0.channel_session_id = v_sessao_nova.id
     )
  then
    -- A versão publicada vigente já atende esta conexão pelo vínculo (a
    -- publicação leva os vínculos da versão anterior): a herança está de pé.
    if exists (
         select 1
           from public.ai_agent_version_channels ch
           join public.ai_agents a0
             on a0.organization_id = ch.organization_id
            and a0.published_version_id = ch.agent_version_id
           join public.ai_agent_versions v0
             on v0.organization_id = a0.organization_id
            and v0.id = a0.published_version_id
          where ch.organization_id = p_organization_id
            and ch.channel_session_id = v_sessao_nova.id
            and a0.archived_at is null
            and v0.status = 'published'
       )
    then
      v_ligou := true;
    else
      -- (a) a versão do agente que a CONVERSA está usando (a stickiness do
      -- roteador), se ele ATENDE a conexão de origem pelo número — a versão é
      -- daquele número ou tem vínculo com ele em ai_agent_version_channels —
      -- e ainda estiver publicado e não arquivado. Especialista de roteador
      -- tem versão sem número e não atende a conexão pelo número; quando a
      -- origem tem roteador ativo, ele não é ligado ao número novo (a conexão
      -- nova fica sem agente até o dono configurar).
      if v_conversa.active_ai_agent_id is not null then
        select v.id into v_versao
          from public.ai_agents a
          join public.ai_agent_versions v
            on v.organization_id = a.organization_id and v.id = a.published_version_id
        where a.organization_id = p_organization_id
          and a.id = v_conversa.active_ai_agent_id
          and a.archived_at is null
          and v.status = 'published'
          and not exists (
            select 1
              from public.ai_routers r
             where r.organization_id = p_organization_id
               and r.channel_session_id = v_sessao_origem.id
               and r.is_active
          )
          and (
            v.channel_session_id = v_sessao_origem.id
            or exists (
              select 1
                from public.ai_agent_version_channels ch
               where ch.organization_id = p_organization_id
                 and ch.agent_version_id = v.id
                 and ch.channel_session_id = v_sessao_origem.id
            )
          )
        limit 1;
      end if;

      -- (b) o caso comum: a conversa não tem agente grudado, e quem atende o
      -- número de origem é a versão PUBLICADA — mesma ordem de desempate do
      -- seletor do motor (`escolherAgenteDoNumero`: no ar antes de pausado,
      -- prioridade desc, mais antigo primeiro).
      if v_versao is null then
        select v.id into v_versao
          from public.ai_agents a
          join public.ai_agent_versions v
            on v.organization_id = a.organization_id and v.id = a.published_version_id
        where a.organization_id = p_organization_id
          and a.archived_at is null
          and v.status = 'published'
          and v.channel_session_id = v_sessao_origem.id
        order by (a.paused_at is not null) asc, a.priority desc, a.created_at asc, a.id
        limit 1;
      end if;

      -- Agente arquivado ou sem versão publicada não é herdado: a conexão fica
      -- como hoje (sem agente) em vez de apontar para um agente que não executa.
      if v_versao is not null then
        -- O vínculo é ADITIVO: a versão passa a atender também a conexão nova e a
        -- antiga segue com o que tinha. É o que faz o seletor do turno e o portão
        -- do dreno enxergarem a versão publicada nesta conexão.
        insert into public.ai_agent_version_channels
          (organization_id, agent_version_id, channel_session_id)
        values
          (p_organization_id, v_versao, v_sessao_nova.id)
        on conflict (agent_version_id, channel_session_id) do nothing;
        v_ligou := true;
      end if;
    end if;
  end if;

  -- ─── 2. a regra de distribuição ───────────────────────────────────────────
  -- Copia a POLICY (modo de distribuição e destino padrão) e os responsáveis.
  -- Só a policy: nenhuma conversa é atribuída aqui.
  select p.id into v_politica
    from public.channel_routing_policies p
   where p.organization_id = p_organization_id
     and p.channel_session_id = v_sessao_origem.id;

  if v_politica is not null
     and not exists (
       select 1
         from public.channel_routing_policies p2
        where p2.organization_id = p_organization_id
          and p2.channel_session_id = v_sessao_nova.id
     )
  then
    insert into public.channel_routing_policies
      (organization_id, channel_session_id, distribution_mode, default_assignee_user_id)
    select p.organization_id,
           v_sessao_nova.id,
           p.distribution_mode,
           -- o destino padrão só viaja se ainda for membro ativo (FK da tabela)
           case when exists (
             select 1 from public.user_organizations u
              where u.organization_id = p.organization_id
                and u.user_id = p.default_assignee_user_id
                and u.revoked_at is null
           ) then p.default_assignee_user_id end
      from public.channel_routing_policies p
     where p.organization_id = p_organization_id
       and p.id = v_politica
    on conflict (organization_id, channel_session_id) do nothing
    returning id into v_nova_politica;

    if v_nova_politica is not null then
      insert into public.channel_routing_responsibles (organization_id, policy_id, user_id)
      select r.organization_id, v_nova_politica, r.user_id
        from public.channel_routing_responsibles r
        join public.user_organizations u
          on u.organization_id = r.organization_id
         and u.user_id = r.user_id
         and u.revoked_at is null
       where r.organization_id = p_organization_id
         and r.policy_id = v_politica
      on conflict (policy_id, user_id) do nothing;
      v_herdou_politica := true;
    end if;
  end if;

  -- ─── 3. o estado de pré-go-live ───────────────────────────────────────────
  -- Mora em `channel_sessions.metadata` (`ai_gate` + `ai_gate_mode` +
  -- `ai_test_phone_numbers`), que é o que `decidirElegibilidadeDaConversa` lê.
  -- A conexão nova nasce no estado de fábrica; é só nesse estado que ela herda.
  v_meta_nova := coalesce(v_sessao_nova.metadata, '{}'::jsonb);
  v_meta_origem := coalesce(v_sessao_origem.metadata, '{}'::jsonb);

  v_heranca := jsonb_strip_nulls(jsonb_build_object(
    'ai_gate', v_meta_origem -> 'ai_gate',
    'ai_gate_mode', v_meta_origem -> 'ai_gate_mode',
    'ai_test_phone_numbers',
      case when jsonb_typeof(v_meta_origem -> 'ai_test_phone_numbers') = 'array'
           then v_meta_origem -> 'ai_test_phone_numbers' end
  ));
  v_atual := jsonb_strip_nulls(jsonb_build_object(
    'ai_gate', v_meta_nova -> 'ai_gate',
    'ai_gate_mode', v_meta_nova -> 'ai_gate_mode',
    'ai_test_phone_numbers',
      case when jsonb_typeof(v_meta_nova -> 'ai_test_phone_numbers') = 'array'
           then v_meta_nova -> 'ai_test_phone_numbers' end
  ));

  if v_heranca <> '{}'::jsonb
     and v_heranca is distinct from v_atual
     -- estado de fábrica da conexão nova: pré-go-live, allowlist, lista vazia
     and coalesce(v_meta_nova ->> 'ai_gate', 'allowlist') = 'allowlist'
     and coalesce(v_meta_nova ->> 'ai_gate_mode', 'pre_go_live') = 'pre_go_live'
     and coalesce(
           jsonb_array_length(
             case when jsonb_typeof(v_meta_nova -> 'ai_test_phone_numbers') = 'array'
                  then v_meta_nova -> 'ai_test_phone_numbers' end),
           0) = 0
  then
    update public.channel_sessions cs
       set metadata = coalesce(cs.metadata, '{}'::jsonb) || v_heranca
     where cs.organization_id = p_organization_id
       and cs.id = v_sessao_nova.id;
    v_herdou_pre := true;
  end if;

  return jsonb_build_object(
    'aplicado', true,
    'sessao_origem', v_sessao_origem.id,
    'sessao_nova', v_sessao_nova.id,
    'versao', v_versao,
    'ligou_versao', v_ligou,
    'politica', v_nova_politica,
    'herdou_politica', v_herdou_politica,
    'herdou_pre_go_live', v_herdou_pre
  );
end;
$fn$;

revoke all on function public.fn_conexao_nova_copia_a_sessao(uuid, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.fn_conexao_nova_copia_a_sessao(uuid, uuid, uuid)
  to service_role;

comment on function public.fn_conexao_nova_copia_a_sessao(uuid, uuid, uuid) is
  'Copia para a conexão da conversa, vinda da conexão de origem, o vínculo versão↔número da versão publicada que atende o número, a regra de distribuição (channel_routing_policies + responsibles) e o estado de pré-go-live (channel_sessions.metadata.ai_gate/ai_gate_mode/ai_test_phone_numbers) — só o que falta na conexão nova, e nada quando ela já tem configuração própria (#4013).';

-- ─── a herança da conversa que NASCE ────────────────────────────────────────
create or replace function public.fn_conexao_nova_herda_configuracao(
  p_organization_id uuid,
  p_conversation_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_conversa        public.conversations;
  v_origem          public.conversations;
  v_sessao_nova     public.channel_sessions;
  v_agente          uuid;
  v_versao          uuid;
  v_copia           jsonb;
  v_herdou_agente   boolean := false;
begin
  select c.* into v_conversa
    from public.conversations c
   where c.id = p_conversation_id
     and c.organization_id = p_organization_id;

  if not found or v_conversa.is_group then
    return jsonb_build_object('aplicado', false, 'motivo', 'conversa_inexistente_ou_grupo');
  end if;

  select cs.* into v_sessao_nova
    from public.channel_sessions cs
   where cs.organization_id = v_conversa.organization_id
     and cs.id = v_conversa.channel_session_id;

  -- "A conversa mais recente do mesmo contato": a MESMA busca de
  -- `fn_conversa_que_continua` (mesma organização, mesmo contato, 1:1, ordem por
  -- updated_at desc, id) — trocando "o número do destino" por "outra conexão que
  -- saiu do ar". A organização entra no WHERE, nunca no JOIN: conversa de outra
  -- empresa não é fonte.
  --
  -- ⚠️ O FILTRO DA SESSÃO DE ORIGEM é o que separa "o mesmo número voltou" de
  -- "esta empresa tem dois números": quem está `WORKING` está no ar e é dono da
  -- própria configuração. Só a conexão que saiu do ar (STOPPED/FAILED/STARTING/
  -- SCAN_QR_CODE) é a antecessora do número que voltou. E, quando as duas
  -- conexões declaram telefone, eles têm de ser o MESMO número canônico
  -- (`fn_telefone_canonico`: dígitos, nono dígito do celular BR) — telefone
  -- diferente é outro número, mesmo com a conexão antiga desligada.
  select s.* into v_origem
    from public.conversations s
    join public.channel_sessions o
      on o.organization_id = s.organization_id
     and o.id = s.channel_session_id
   where s.organization_id = v_conversa.organization_id
     and s.contact_id = v_conversa.contact_id
     and s.is_group = false
     and s.id <> v_conversa.id
     and s.channel_session_id <> v_conversa.channel_session_id
     and o.status <> 'WORKING'
     and (
       o.phone_number is null
       or v_sessao_nova.phone_number is null
       or public.fn_telefone_canonico(o.phone_number)
          = public.fn_telefone_canonico(v_sessao_nova.phone_number)
     )
   order by s.updated_at desc, s.id
   limit 1;

  if not found then
    return jsonb_build_object('aplicado', false, 'motivo', 'sem_conversa_anterior_em_outra_conexao');
  end if;

  -- ─── o agente que a conversa passa a ter ──────────────────────────────────
  -- Só quando ela NÃO tem agente: a conversa nova nasce sem, e a reusada já
  -- traz o dela. Conexão que já tem configuração própria não é sobrescrita.
  if v_conversa.active_ai_agent_id is null
     and not exists (
       select 1
         from public.ai_agents a0
         join public.ai_agent_versions v0
           on v0.organization_id = a0.organization_id and v0.id = a0.published_version_id
        where a0.organization_id = v_conversa.organization_id
          and a0.archived_at is null
          and v0.status = 'published'
          and v0.channel_session_id = v_conversa.channel_session_id
     )
     and not exists (
       select 1
         from public.ai_agent_version_channels ch
         join public.ai_agents a0
           on a0.organization_id = ch.organization_id
          and a0.published_version_id = ch.agent_version_id
         join public.ai_agent_versions v0
           on v0.organization_id = a0.organization_id
          and v0.id = a0.published_version_id
        where ch.organization_id = v_conversa.organization_id
          and ch.channel_session_id = v_conversa.channel_session_id
          and a0.archived_at is null
          and v0.status = 'published'
     )
  then
    -- (a) o agente que a conversa de origem estava usando (a stickiness do
    -- roteador), se ele ATENDE a conexão de origem pelo número — a versão é
    -- daquele número ou tem vínculo com ele em ai_agent_version_channels —
    -- e ainda estiver publicado e não arquivado. Especialista de roteador tem
    -- versão sem número e não atende a conexão pelo número; quando a origem
    -- tem roteador ativo, ele não é ligado ao número novo (a conexão nova
    -- fica sem agente até o dono configurar).
    v_agente := v_origem.active_ai_agent_id;
    if v_agente is not null then
      select a.id, a.published_version_id into v_agente, v_versao
        from public.ai_agents a
        join public.ai_agent_versions v
          on v.organization_id = a.organization_id and v.id = a.published_version_id
       where a.organization_id = v_conversa.organization_id
         and a.id = v_agente
         and a.archived_at is null
         and v.status = 'published'
         and not exists (
           select 1
             from public.ai_routers r
            where r.organization_id = v_conversa.organization_id
              and r.channel_session_id = v_origem.channel_session_id
              and r.is_active
         )
         and (
           v.channel_session_id = v_origem.channel_session_id
           or exists (
             select 1
               from public.ai_agent_version_channels ch
              where ch.organization_id = v_conversa.organization_id
                and ch.agent_version_id = v.id
                and ch.channel_session_id = v_origem.channel_session_id
           )
         )
       limit 1;
      if not found then
        v_agente := null;
        v_versao := null;
      end if;
    end if;

    -- (b) o caso comum: a origem não tem agente grudado, e quem atende o número
    -- dela é a versão PUBLICADA — mesma ordem de desempate do seletor do motor
    -- (`escolherAgenteDoNumero`: no ar antes de pausado, prioridade desc, mais
    -- antigo primeiro).
    if v_agente is null then
      select a.id, v.id into v_agente, v_versao
        from public.ai_agents a
        join public.ai_agent_versions v
          on v.organization_id = a.organization_id and v.id = a.published_version_id
       where a.organization_id = v_conversa.organization_id
         and a.archived_at is null
         and v.status = 'published'
         and v.channel_session_id = v_origem.channel_session_id
       order by (a.paused_at is not null) asc, a.priority desc, a.created_at asc, a.id
       limit 1;
    end if;

    if v_agente is not null and v_versao is not null then
      update public.conversations c
         set active_ai_agent_id = v_agente
       where c.id = v_conversa.id
         and c.organization_id = v_conversa.organization_id
         and c.active_ai_agent_id is null;
      v_herdou_agente := true;
    end if;
  end if;

  -- A configuração da CONEXÃO (versão↔número, distribuição, pré-go-live) fica
  -- numa função só, porque o reuso também precisa dela — e lá a origem é
  -- conhecida (a conexão da conversa que acabou de mudar de endereço).
  v_copia := public.fn_conexao_nova_copia_a_sessao(
    p_organization_id, v_conversa.id, v_origem.channel_session_id);

  return jsonb_build_object(
    'aplicado', true,
    'origem_conversation_id', v_origem.id,
    'origem_channel_session_id', v_origem.channel_session_id,
    'agente', v_agente,
    'versao', v_versao,
    'politica', v_copia -> 'politica',
    'herdou_agente', v_herdou_agente,
    'herdou_politica', coalesce((v_copia ->> 'herdou_politica')::boolean, false),
    'herdou_pre_go_live', coalesce((v_copia ->> 'herdou_pre_go_live')::boolean, false)
  );
end;
$fn$;

revoke all on function public.fn_conexao_nova_herda_configuracao(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.fn_conexao_nova_herda_configuracao(uuid, uuid)
  to service_role;

comment on function public.fn_conexao_nova_herda_configuracao(uuid, uuid) is
  'A conversa que NASCE numa conexão nova herda da conversa mais recente do mesmo contato, numa conexão que SAIU DO AR do mesmo telefone canônico, o agente de IA publicado (conversations.active_ai_agent_id) e a configuração da conexão (versão↔número, regra de distribuição e pré-go-live) — só o que falta na conexão nova. Conexões de números diferentes, ambas no ar, não se misturam. Não funde conversas, não migra histórico, não atribui a ninguém (#4013).';

-- ─── a conversa da conexão que voltou ───────────────────────────────────────
-- A metade que faz o cliente NÃO ganhar conversa nova: quando o número volta
-- por outra conexão, a conversa do par muda de conexão em vez de nascer outra.
-- Mesma régua da herança (origem fora do ar + mesmo telefone canônico), e as
-- duas condições são de dados: mudar o `channel_session_id` de uma linha que
-- pertence a outro número seria endereçar a resposta pelo telefone errado.
--
-- O que a mudança NÃO faz: não toca dono, status, fila nem histórico; não move
-- mensagem nenhuma (elas guardam a conexão por onde passaram, de propósito); e
-- zera `provider_conversation_id`, que é o id da thread no provider ANTERIOR —
-- mandá-lo para a conexão nova seria endereçar uma thread que ela nunca viu (o
-- mesmo cuidado da #3642).
create or replace function public.fn_conversa_da_conexao_que_voltou(
  p_organization_id uuid,
  p_contact_id uuid,
  p_channel_session_id uuid
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_conversa      public.conversations;
  v_sessao_origem uuid;
begin
  -- A candidata: a conversa 1:1 MAIS RECENTE do contato numa conexão que saiu do
  -- ar, do MESMO telefone canônico — e só se o par ainda não existe na conexão
  -- nova (senão é a de lá que vale, e o upsert já a devolveu antes de chegar
  -- aqui). `for update` porque a linha vai mudar de conexão nesta transação.
  select c.* into v_conversa
    from public.conversations c
    join public.channel_sessions o
      on o.organization_id = c.organization_id
     and o.id = c.channel_session_id
    join public.channel_sessions n
      on n.organization_id = c.organization_id
     and n.id = p_channel_session_id
   where c.organization_id = p_organization_id
     and c.contact_id = p_contact_id
     and c.is_group = false
     and c.channel_session_id <> p_channel_session_id
     and o.status <> 'WORKING'
     and o.phone_number is not null
     and n.phone_number is not null
     and public.fn_telefone_canonico(o.phone_number)
        = public.fn_telefone_canonico(n.phone_number)
     and not exists (
       select 1
         from public.conversations x
        where x.organization_id = p_organization_id
          and x.contact_id = p_contact_id
          and x.channel_session_id = p_channel_session_id
          and x.is_group = false
     )
   order by c.updated_at desc, c.id
   limit 1
   for update of c;

  if not found then
    return null;
  end if;

  v_sessao_origem := v_conversa.channel_session_id;

  -- Corrida com outra entrega do mesmo par: o índice único 1:1 (0027) decide.
  -- Quem perde volta para o caminho de INSERT, que relê a linha da vencedora —
  -- a conversa não fica duplicada nem some.
  begin
    update public.conversations
       set channel_session_id = p_channel_session_id,
           provider_conversation_id = null,
           updated_at = now()
     where id = v_conversa.id
       and organization_id = p_organization_id;
  exception when unique_violation then
    return null;
  end;

  -- A configuração da conexão antiga acompanha o número: sem isto a conversa
  -- reusada continuaria atendida por uma conexão sem agente e em pré-go-live.
  perform public.fn_conexao_nova_herda_configuracao(p_organization_id, v_conversa.id);
  perform public.fn_conexao_nova_copia_a_sessao(
    p_organization_id, v_conversa.id, v_sessao_origem);

  return v_conversa.id;
end;
$fn$;

revoke all on function public.fn_conversa_da_conexao_que_voltou(uuid, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.fn_conversa_da_conexao_que_voltou(uuid, uuid, uuid)
  to service_role;

comment on function public.fn_conversa_da_conexao_que_voltou(uuid, uuid, uuid) is
  'Devolve a conversa 1:1 do contato que já existe numa conexão que SAIU DO AR do MESMO telefone canônico e a MUDA para a conexão nova (channel_session_id; provider_conversation_id é zerado, como na #3642), preservando dono, status e histórico — e levando junto a configuração da conexão de origem. Nulo quando não há essa conversa (telefone diferente, origem no ar, outra organização, grupo ou o par já existente na conexão nova): aí a conversa nasce como hoje (#4013).';

-- ─── a entrada: reusa antes de criar; a que nasce herda ─────────────────────
-- `create or replace` na MESMA aridade: nenhuma chamada muda. O corpo é o
-- VIGENTE na `main` (9732 — leitura primeiro, sem `do update set updated_at`,
-- e o canal da conversa tirado da CONEXÃO, #4415; reescrever "de memória" a
-- partir da versão antiga traria de volta a posição de fila que a #5219 tirou
-- e o canal fixo 'whatsapp' que a #4415 tirou). O reuso e a herança entram só
-- quando a conversa do par NÃO existia nesta chamada: a que já existe foi
-- configurada (ou não) pelo dono, e mensagem nova não é evento de configuração.
create or replace function public.fn_upsert_wa_conversation(
  p_org uuid, p_contact uuid, p_session uuid
) returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
  v_canal text;
begin
  -- Leitura primeiro, e sem trava: a conversa do par já existe em quase toda
  -- mensagem, e é por isso que o `do update` custava uma posição de fila por
  -- entrega sem gravar informação nenhuma.
  select id into v_id from public.conversations
   where organization_id = p_org and contact_id = p_contact
     and channel_session_id = p_session and is_group = false;
  if v_id is not null then return v_id; end if;

  -- #4013: o número voltou por OUTRA conexão. A conversa do par numa conexão
  -- que saiu do ar, do mesmo telefone, muda para esta — em vez de o cliente
  -- ganhar uma conversa nova numa conexão que nunca foi configurada.
  v_id := public.fn_conversa_da_conexao_que_voltou(p_org, p_contact, p_session);
  if v_id is not null then return v_id; end if;

  -- O canal da conversa vem da CONEXÃO (#4415): numa conexão de SMS a conversa
  -- nasce 'sms', em qualquer caminho que a abra (SMS recebido, automação,
  -- lembrete da agenda, envio por telefone, campanha). Antes era 'whatsapp' fixo.
  -- Conexão de outra organização ou inexistente cai no padrão de sempre.
  select case when s.provider = 'twilio' then 'sms' else 'whatsapp' end
    into v_canal
    from public.channel_sessions s
   where s.id = p_session and s.organization_id = p_org;

  -- Corrida de criação: `do nothing` mantém o MESMO alvo de conflito do
  -- `on conflict` antigo (o unique parcial 1:1), e a releitura devolve a linha
  -- que a outra transação gravou. Não captura `unique_violation` alheia.
  insert into public.conversations (organization_id, contact_id, channel_session_id, channel, status, is_group, unread_count_for_assignee, metadata)
  values (p_org, p_contact, p_session, coalesce(v_canal, 'whatsapp'), 'open', false, 0, '{}'::jsonb)
  on conflict (organization_id, contact_id, channel_session_id) where is_group = false
  do nothing
  returning id into v_id;

  if v_id is null then
    select id into v_id from public.conversations
     where organization_id = p_org and contact_id = p_contact
       and channel_session_id = p_session and is_group = false;
    return v_id;
  end if;

  -- Só a conversa que NASCE herda. A que já existe foi configurada (ou não)
  -- pelo dono, e mensagem nova não é evento de configuração.
  perform public.fn_conexao_nova_herda_configuracao(p_org, v_id);
  return v_id;
end; $$;

revoke all on function public.fn_upsert_wa_conversation(uuid, uuid, uuid) from public;
revoke execute on function public.fn_upsert_wa_conversation(uuid, uuid, uuid) from anon, authenticated;
grant execute on function public.fn_upsert_wa_conversation(uuid, uuid, uuid) to service_role;

comment on function public.fn_upsert_wa_conversation(uuid, uuid, uuid) is
  'Devolve a conversa 1:1 do par (organização, contato, conexão). Se ela ainda não existe nesta conexão mas existe numa conexão que saiu do ar do MESMO telefone canônico, MUDA essa conversa para a conexão nova (#4013); senão cria — e a que nasce herda a configuração da conexão anterior. Leitura primeiro, sem `do update` (#5219).';


-- ─── a publicação leva os vínculos da versão anterior ────────────────────────
-- A conexão nova atende pelo vínculo versão↔número (0665) da versão PUBLICADA.
-- Quando o dono republica o agente na conexão antiga, a versão anterior vira
-- `superseded` e o vínculo dela deixa de sustentar o portão: a versão que entra
-- precisa herdar esses vínculos quando não declara os seus (#4013, item 2).
create or replace function public.fn_publish_ai_agent_version(
  p_org_id uuid,
  p_agent_id uuid,
  p_version_id uuid,
  p_platform_credential_verified boolean,
  p_expected_provenance text
)
returns table (
  agent_id uuid,
  version_id uuid,
  previous_version_id uuid,
  published_at timestamptz
)
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_agent record;
  v_version record;
  v_credential record;
  v_session record;
  v_model_count integer;
  v_previous_version_id uuid;
  v_published_at timestamptz := now();
begin
  select a.id, a.organization_id, a.published_version_id, a.archived_at
    into v_agent
  from public.ai_agents a
  where a.id = p_agent_id
  for update;

  if not found then
    raise exception 'agent_not_found' using errcode = 'P0001';
  end if;
  if v_agent.organization_id <> p_org_id then
    raise exception 'agent_not_found' using errcode = 'P0001';
  end if;
  if v_agent.archived_at is not null then
    raise exception 'agent_archived' using errcode = 'P0001';
  end if;

  select v.id, v.organization_id, v.agent_id, v.status, v.provider, v.model,
         v.credential_id, v.channel_session_id, v.provisioning_origin
    into v_version
  from public.ai_agent_versions v
  where v.id = p_version_id
  for update;

  if not found then
    raise exception 'version_not_found' using errcode = 'P0001';
  end if;
  if v_version.agent_id <> p_agent_id or v_version.organization_id <> p_org_id then
    raise exception 'version_not_found' using errcode = 'P0001';
  end if;
  if p_expected_provenance is not null and (
    p_expected_provenance not in('onboarding','legacy_reconciliation') or
    v_version.provisioning_origin is distinct from p_expected_provenance or
    (select count(*) from public.ai_agent_versions own_version where own_version.organization_id=p_org_id and own_version.agent_id=p_agent_id)<>1
  ) then raise exception 'existing_version_requires_review' using errcode='P0001';end if;
  if v_version.status not in ('draft', 'superseded') then
    raise exception 'version_invalid_state' using errcode = 'P0001';
  end if;

  if v_version.credential_id is null and p_platform_credential_verified is not true then
    raise exception 'credential_missing' using errcode = 'P0001';
  end if;

  if v_version.credential_id is not null then
  select c.id, c.organization_id, c.provider, c.is_active, c.validated_at,
         c.models_available
    into v_credential
  from public.ai_provider_credentials c
  where c.id = v_version.credential_id;

  if not found or v_credential.organization_id <> p_org_id then
    raise exception 'credential_not_found' using errcode = 'P0001';
  end if;
  if not v_credential.is_active then
    raise exception 'credential_inactive' using errcode = 'P0001';
  end if;
  if v_credential.validated_at is null then
    raise exception 'credential_not_validated' using errcode = 'P0001';
  end if;
  if v_credential.provider <> v_version.provider then
    raise exception 'credential_provider_mismatch' using errcode = 'P0001';
  end if;

  end if;

  -- Especialistas de roteador não têm channel_session_id na própria versão:
  -- o roteador é dono do canal, e o runtime os carrega SOMENTE por agent_id.
  -- Não requerer roteador ATIVO: os membros precisam ser publicados ANTES de
  -- ativá-lo, sem competir com o agente publicado diretamente no canal.
  if v_version.channel_session_id is null then
    select s.id, s.organization_id, s.status
      into v_session
    from public.ai_router_members rm
    join public.ai_routers r
      on r.id = rm.router_id and r.organization_id = p_org_id
    join public.channel_sessions s
      on s.id = r.channel_session_id and s.organization_id = p_org_id
    where rm.agent_id = p_agent_id and rm.organization_id = p_org_id
    order by (s.status = 'WORKING') desc, r.created_at asc, r.id asc
    limit 1;
  else
    select s.id, s.organization_id, s.status
      into v_session
    from public.channel_sessions s
    where s.id = v_version.channel_session_id;
  end if;

  if not found or v_session.organization_id <> p_org_id then
    raise exception 'channel_session_not_found' using errcode = 'P0001';
  end if;
  if v_session.status <> 'WORKING' then
    raise exception 'channel_session_offline' using errcode = 'P0001';
  end if;

  -- `custom` e o login por assinatura consultam um catálogo autenticado ou
  -- específico da empresa; quem confirma que o modelo existe é a lista
  -- gravada na credencial já conferida acima. Não usar `ai_models`, que é
  -- global entre organizações.
  if v_version.provider in ('custom', 'openai-assinatura') then
    if v_version.credential_id is null then
      raise exception 'model_not_found' using errcode = 'P0001';
    end if;
    if not (v_version.model = any(coalesce(v_credential.models_available, '{}'::text[]))) then
      raise exception 'model_not_found' using errcode = 'P0001';
    end if;
  else
    select count(*)
      into v_model_count
    from public.ai_models m
    where m.provider = v_version.provider
      and m.model_id = v_version.model
      and m.deprecated_at is null;

    if v_model_count = 0 then
      raise exception 'model_not_found' using errcode = 'P0001';
    end if;
  end if;

  v_previous_version_id := v_agent.published_version_id;

  -- #4013: a publicação leva os vínculos versão↔número da versão anterior
  -- quando a versão nova não declara os seus. Sem isto a conexão que a versão
  -- anterior atendia por vínculo (herança da conexão nova) fica órfã depois da
  -- republicação — a versão nova não atende o número e o vínculo antigo aponta
  -- para uma versão substituída. Os vínculos da versão anterior ficam onde
  -- estão, como declaração histórica dela.
  if v_previous_version_id is not null and v_previous_version_id <> p_version_id then
    insert into public.ai_agent_version_channels
      (organization_id, agent_version_id, channel_session_id)
    select ch.organization_id, p_version_id, ch.channel_session_id
      from public.ai_agent_version_channels ch
     where ch.organization_id = p_org_id
       and ch.agent_version_id = v_previous_version_id
       and not exists (
         select 1
           from public.ai_agent_version_channels nova
          where nova.organization_id = p_org_id
            and nova.agent_version_id = p_version_id
       )
    on conflict (agent_version_id, channel_session_id) do nothing;
  end if;

  if v_previous_version_id is not null and v_previous_version_id <> p_version_id then
    update public.ai_agent_versions
       set status = 'superseded', superseded_at = v_published_at
     where id = v_previous_version_id;
  end if;

  update public.ai_agent_versions
     set status = 'published',
         published_at = v_published_at,
         superseded_at = null
   where id = p_version_id;

  update public.ai_agents
     set published_version_id = p_version_id,
         updated_at = v_published_at
   where id = p_agent_id;

  return query
    select p_agent_id, p_version_id, v_previous_version_id, v_published_at;
end;
$$;

revoke execute on function public.fn_publish_ai_agent_version(uuid,uuid,uuid,boolean,text) from public,anon,authenticated;
grant execute on function public.fn_publish_ai_agent_version(uuid,uuid,uuid,boolean,text) to service_role;
