import { execFileSync } from "node:child_process";
import { beforeAll, describe, expect, it } from "vitest";

/**
 * G1-02 — RLS isolation invariant.
 *
 * Runs against the ephemeral Postgres container started by scripts/test-db.sh
 * (baseline.sql already applied). Seeds 2 orgs + 1 user each, then proves that
 * a user of org A sees ZERO rows of org B in conversations / messages /
 * contacts / crm_leads under RLS, with JWT claims simulated via
 * set_config('request.jwt.claims', ...) — the same auth.uid() /
 * fn_user_org_ids() path production policies use.
 */

const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error(
    "TEST_DB_CONTAINER not set — run this suite via `pnpm test:db` (scripts/test-db.sh)",
  );
}
const containerName: string = container;

/** Runs a SQL script in ONE psql session inside the container; returns stdout (tuples-only). */
function sql(script: string): string {
  return execFileSync(
    "docker",
    [
      "exec",
      "-i",
      containerName,
      "psql",
      "-U",
      "postgres",
      "-d",
      "postgres",
      "-v",
      "ON_ERROR_STOP=1",
      "-tA",
      "-f",
      "-",
    ],
    { input: script, encoding: "utf8" },
  ).trim();
}

// Fixed UUIDs make the seed idempotent (on conflict do nothing).
const ORG_A = "aaaaaaaa-0000-4000-8000-000000000001";
const ORG_B = "bbbbbbbb-0000-4000-8000-000000000002";
const USER_A = "aaaaaaaa-1111-4000-8000-000000000001";
const USER_B = "bbbbbbbb-1111-4000-8000-000000000002";
const SESS_A = "aaaaaaaa-2222-4000-8000-000000000001";
const SESS_B = "bbbbbbbb-2222-4000-8000-000000000002";

/**
 * Runs SELECTs as the `authenticated` role with the given user's JWT claims,
 * exactly how PostgREST/Supabase set them: session role + request.jwt.claims.
 */
function countAs(userId: string, countQuery: string): number {
  const out = sql(`
    set role authenticated;
    select set_config('request.jwt.claims', '{"sub":"${userId}"}', false);
    ${countQuery}
  `);
  // Output lines: set_config echo, then the count (last line).
  const lines = out.split("\n");
  const last = lines[lines.length - 1];
  if (last === undefined || !/^\d+$/.test(last)) {
    throw new Error(`unexpected psql output: ${out}`);
  }
  return Number(last);
}

function seedOrg(org: string, user: string, sess: string, tag: string): string {
  // No real PII: synthetic emails/names only (LGPD).
  return `
    insert into auth.users (id, email) values ('${user}', 'rls-${tag}@invariant.test')
      on conflict (id) do nothing;
    insert into public.organizations (id, slug, legal_name, display_name)
      values ('${org}', 'rls-inv-${tag}', 'RLS Invariant ${tag}', 'RLS ${tag}')
      on conflict (id) do nothing;
    insert into public.user_organizations (user_id, organization_id, role, accepted_at)
      values ('${user}', '${org}', 'agent', now())
      on conflict do nothing;
    insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
      values ('${sess}', '${org}', 'rls-inv-${tag}', '\\x00'::bytea)
      on conflict (id) do nothing;
  `;
}

beforeAll(() => {
  // O módulo financeiro INSTALADO antes de semear (#1907, item 3): as cinco
  // tabelas da comanda saíram do `baseline.sql` e nascem na provisionadora
  // (ADR-0002 D2/D3). Sem esta chamada as linhas de `sales`/`sale_items` do
  // seed morrem com `relation "sales" does not exist` — e a D8 manda a
  // varredura rodar num banco COM o módulo, não perder a cobertura.
  sql("select public.fn_financeiro_provisionar();");
  sql(seedOrg(ORG_A, USER_A, SESS_A, "a") + seedOrg(ORG_B, USER_B, SESS_B, "b"));
  // Contact → conversation → message + pipeline → stage → lead, per org.
  sql(`
    do $seed$
    declare
      v_org uuid;
      v_sess uuid;
      v_contact uuid;
      v_conv uuid;
      v_pipe uuid;
      v_stage uuid;
      v_agent uuid;
      v_version uuid;
      v_case uuid;
      v_boundary jsonb;
      v_proposta uuid;
      v_attendant uuid;
      v_account uuid;
      v_method uuid;
      v_event_type uuid;
      v_sale uuid;
      v_camp    uuid;
      v_sale_item uuid;
      v_empresa uuid;
      v_pessoa uuid;
      v_lote uuid;
      v_regra uuid;
    begin
      foreach v_org in array array['${ORG_A}'::uuid, '${ORG_B}'::uuid] loop
        select id into v_sess from public.channel_sessions where organization_id = v_org limit 1;

        select id into v_contact from public.contacts
          where organization_id = v_org and display_name = 'RLS Invariant Contact';
        if v_contact is null then
          insert into public.contacts (organization_id, display_name)
            values (v_org, 'RLS Invariant Contact') returning id into v_contact;
        end if;

        select id into v_conv from public.conversations
          where organization_id = v_org and contact_id = v_contact;
        if v_conv is null then
          insert into public.conversations (organization_id, contact_id, channel_session_id)
            values (v_org, v_contact, v_sess) returning id into v_conv;
        end if;

        if not exists (select 1 from public.messages where organization_id = v_org) then
          insert into public.messages (organization_id, conversation_id, channel_session_id, contact_id, type, direction, body)
            values (v_org, v_conv, v_sess, v_contact, 'text', 'inbound', 'rls invariant probe');
        end if;

        -- migration 9678 (#4075) — o comentário do Instagram guardado como fato.
        -- O texto é o que o cliente escreveu PUBLICAMENTE num post; vazar a linha
        -- entrega ao vizinho quem comentou o quê, e com que palavra — que é
        -- exatamente o que o gatilho da automação usa para agir.
        if not exists (select 1 from public.channel_comments where organization_id = v_org) then
          insert into public.channel_comments
            (organization_id, channel_session_id, provider, platform, external_id,
             post_id, author_id, author_username, text, contact_id, comment_created_at)
          values (v_org, v_sess, 'zernio', 'instagram', 'rls-inv-' || v_org::text,
                  'rls-inv-post', 'rls-inv-author', 'rls_inv', 'comentário de prova', v_contact, now());
        end if;

        -- migration 0419 — o rascunho sugerido por integração (#1611): o TEXTO
        -- que outro sistema escreveu para esta pessoa, guardado ANTES de alguém
        -- clicar em enviar. Vazar a linha entregaria ao vizinho a mensagem que a
        -- empresa ainda não mandou — e a leitura da inbox é pela sessão do
        -- atendente, por isso a policy precisa valer nos dois sentidos.
        if not exists (select 1 from public.conversation_drafts where organization_id = v_org) then
          insert into public.conversation_drafts
            (organization_id, conversation_id, body, source, expires_at)
          values (v_org, v_conv, 'RLS invariant rascunho sugerido', 'erp', now() + interval '24 hours');
        end if;

        -- 0227: sugestões contêm texto privado da conversa. Os dois tenants
        -- recebem uma linha real, com todos os FKs e a fronteira canônica.
        -- A prova abaixo usa JWT authenticated; não é só inspeção de policy.
        if not exists (select 1 from public.ai_reply_drafts where organization_id = v_org) then
          v_boundary := public.fn_service_begin(v_org, v_contact);
          v_conv := (v_boundary->>'conversation_id')::uuid;
          insert into public.ai_agents (organization_id, name, system_prompt, operation_mode)
            values (v_org, 'RLS Invariant Assistant', 'RLS invariant private prompt', 'assisted')
            returning id into v_agent;
          insert into public.ai_agent_versions
            (organization_id, agent_id, version_number, system_prompt, provider, model, channel_session_id, status)
            values (v_org, v_agent, 1, 'RLS invariant private prompt', 'anthropic', 'rls-test-model', v_sess, 'published')
            returning id into v_version;
          update public.ai_agents set published_version_id = v_version
            where organization_id = v_org and id = v_agent;
          insert into public.ai_reply_drafts
            (organization_id, conversation_id, contact_id, agent_id, agent_version_id,
             channel_session_id, service_boundary, context_revision, operation_revision,
             status, original_body)
            values (v_org, v_conv, v_contact, v_agent, v_version, v_sess, v_boundary,
              (select reply_context_revision from public.conversations where organization_id = v_org and id = v_conv),
              (select operation_revision from public.ai_agents where organization_id = v_org and id = v_agent),
              'pending', 'RLS invariant private reply');
        end if;

        -- 0665 (#2796): o vínculo versão↔número. O agente passa a declarar em
        -- quais números atende; o número PRINCIPAL segue em
        -- ai_agent_versions.channel_session_id. A linha abaixo vincula a versão
        -- publicada acima ao número da organização, para o caso de isolamento
        -- desta lista (o agent semeado é controle positivo legítimo: a leitura
        -- é org-scoped sem gate de papel).
        if not exists (select 1 from public.ai_agent_version_channels where organization_id = v_org) then
          insert into public.ai_agent_version_channels
            (organization_id, agent_version_id, channel_session_id)
          select v_org, v.id, v_sess
            from public.ai_agent_versions v
           where v.organization_id = v_org
           order by v.version_number desc
           limit 1;
        end if;

        -- 0281: a conversa INTERNA da equipe com a IA sobre um caso. Guarda o
        -- texto que a pessoa perguntou e a resposta que a IA deu sobre um
        -- contato identificável — vazar entre organizações entregaria ao
        -- vizinho a deliberação inteira sobre um cliente que não é dele.
        --
        -- ⚠️ ARMADILHA DESTA SEMENTE, escrita para o próximo não cair nela: o
        -- controle positivo só passa porque a conversa semeada tem
        -- 'assigned_to_user_id' NULO e o default de 'visibility_mode' é
        -- 'own_and_unassigned'. A policy desta tabela chama
        -- 'fn_can_view_conversation', e o usuário semeado aqui é 'agent' — quem
        -- atribuir a conversa a OUTRA pessoa neste seed deixa o caso vermelho
        -- por ACERTO, e a "correção" natural seria afrouxar a policy. O eixo de
        -- visibilidade (que é a razão de a tabela existir com 'conversation_id'
        -- dentro) é medido em 'conversa-do-caso-visibilidade.test.ts', com
        -- organização em 'visibility_mode = 'own'' e dois atendentes.
        if not exists (select 1 from public.agent_case_chat_messages where organization_id = v_org) then
          select id into v_case from public.agent_cases
            where organization_id = v_org and conversation_id = v_conv limit 1;
          if v_case is null then
            insert into public.agent_cases (organization_id, conversation_id, title, summary, blocker)
              values (v_org, v_conv, 'RLS Invariant Case', 'RLS invariant private summary',
                      'RLS invariant private blocker')
              returning id into v_case;
          end if;
          insert into public.agent_case_chat_messages
            (organization_id, case_id, conversation_id, contact_id, turn_id, author_kind, body)
          values
            (v_org, v_case, v_conv, v_contact, gen_random_uuid(), 'human',
             'RLS invariant private question');
        end if;

        -- 0291: a passagem do atendimento para uma pessoa. A coluna body é a
        -- narrativa que a IA escreveu sobre o cliente, e notes são as palavras
        -- literais dele — vazar entre organizações entrega ao vizinho o
        -- atendimento inteiro de alguém que não é cliente dele.
        -- (sem crase nesta prosa: o bloco inteiro é um template literal de JS.)
        --
        -- ⚠️ A MESMA ARMADILHA da semente acima: o controle positivo só passa
        -- porque 'v_conv' está SEM dono e o default de 'visibility_mode' é
        -- 'own_and_unassigned'. Atribuir a conversa aqui deixa o caso vermelho
        -- por ACERTO, e a "correção" natural seria afrouxar a policy.
        if not exists (select 1 from public.passagens_de_atendimento where organization_id = v_org) then
          insert into public.passagens_de_atendimento
            (organization_id, contact_id, conversation_id, motor, origem, motivo_codigo, body, notes)
          values
            (v_org, v_contact, v_conv, 'engine', 'pedido_explicito', 'requested_human',
             'RLS invariant private briefing', 'RLS invariant literal words');
        end if;

        select id into v_pipe from public.crm_pipelines
          where organization_id = v_org and slug = 'rls-inv';
        if v_pipe is null then
          insert into public.crm_pipelines (organization_id, name, slug)
            values (v_org, 'RLS Invariant', 'rls-inv') returning id into v_pipe;
        end if;

        select id into v_stage from public.crm_stages
          where organization_id = v_org and pipeline_id = v_pipe and slug = 'novo';
        if v_stage is null then
          insert into public.crm_stages (organization_id, pipeline_id, name, slug, position)
            values (v_org, v_pipe, 'Novo', 'novo', 1000) returning id into v_stage;
        end if;

        if not exists (select 1 from public.crm_leads where organization_id = v_org) then
          insert into public.crm_leads (organization_id, pipeline_id, stage_id, title)
            values (v_org, v_pipe, v_stage, 'RLS invariant lead');
        end if;

        -- crm_proposals/crm_proposal_items (migration 0464): a proposta comercial.
        -- crm_proposal_items tem organization_id próprio, com trigger de
        -- consistência contra crm_proposals.organization_id
        -- (fn_verificar_org_do_item_da_proposta) — o insert abaixo usa v_org nos
        -- dois lados de propósito, para não bater na trava. Select-then-if-null-
        -- insert, mesmo padrão de v_pipe/v_stage acima: precisa de v_proposta
        -- preenchido em toda passada do loop (o seed roda 2x, uma por org), não
        -- só na primeira.
        select id into v_proposta from public.crm_proposals
          where organization_id = v_org and titulo = 'RLS invariant proposal';
        if v_proposta is null then
          insert into public.crm_proposals
            (organization_id, lead_id, contact_id, titulo, total_cents)
          select v_org, id, v_contact, 'RLS invariant proposal', 1000
          from public.crm_leads where organization_id = v_org limit 1
          returning id into v_proposta;
        end if;

        if not exists (
          select 1 from public.crm_proposal_items where proposal_id = v_proposta
        ) then
          insert into public.crm_proposal_items
            (proposal_id, organization_id, descricao, quantidade, preco_unitario_cents, position)
          values (v_proposta, v_org, 'RLS invariant item', 1, 1000, 1000);
        end if;

        -- 0772 (#3316) — a fila de proposta de campo do card lida num documento:
        -- o trecho e os valores sao o dado que a IA leu sobre a PESSOA, e a
        -- linha existe so ate alguem confirmar em revisao. Os DOIS tenants
        -- recebem uma linha real (o cross-tenant de org A lendo org B vale
        -- porque org B tambem tem, nao porque esta vazia).
        if not exists (select 1 from public.lead_field_proposals where organization_id = v_org) then
          insert into public.lead_field_proposals
            (organization_id, lead_id, campo, valor_proposto, trecho, expires_at)
          select v_org, id, 'telefone', '"valor da proposta"'::jsonb,
                 'RLS invariant proposta lida num documento', now() + interval '7 days'
          from public.crm_leads where organization_id = v_org limit 1;
        end if;

        if not exists (select 1 from public.org_guardrail_layers where organization_id = v_org) then
          insert into public.org_guardrail_layers (organization_id, layer, enabled)
            values (v_org, 'jailbreak', true);
        end if;

        if not exists (select 1 from public.org_memory_versions where organization_id = v_org) then
          insert into public.org_memory_versions (organization_id, version_number, content)
            values (v_org, 1, 'RLS invariant memory doc');
        end if;

        if not exists (select 1 from public.org_memory_entries where organization_id = v_org) then
          insert into public.org_memory_entries (organization_id, title, body, source)
            values (v_org, 'RLS invariant entry', 'RLS invariant body', 'manual');
        end if;

        if not exists (select 1 from public.skill_activations where organization_id = v_org) then
          insert into public.skill_activations (organization_id, skill_name, trigger)
            values (v_org, 's', 'hard');
        end if;

        if not exists (select 1 from public.ai_routers where organization_id = v_org) then
          insert into public.ai_routers (organization_id, name, channel_session_id)
            values (v_org, 'RLS Invariant Router', v_sess);
        end if;

        if not exists (select 1 from public.ai_router_decisions where organization_id = v_org) then
          insert into public.ai_router_decisions (organization_id, outcome)
            values (v_org, 'no_match');
        end if;

        if not exists (select 1 from public.knowledge_searches where organization_id = v_org) then
          insert into public.knowledge_searches (organization_id, hits, top_score, threshold)
            values (v_org, 1, 0.81, 0.72);
        end if;

        -- contact_field_proposals (migration 0123): a fila guarda e-mail e
        -- telefone que o cliente DITOU na conversa — PII crua, e a tabela nasce
        -- com CRUD inteiro para "authenticated" (o ALTER DEFAULT PRIVILEGES do
        -- baseline vale para todo objeto criado no apêndice). A única coisa
        -- entre o tenant A e o e-mail do cliente do tenant B é a policy.
        if not exists (select 1 from public.contact_field_proposals where organization_id = v_org) then
          insert into public.contact_field_proposals
            (organization_id, contact_id, campo, valor_proposto, expires_at)
            values (v_org, v_contact, 'email', 'rls-invariant@exemplo.test', now() + interval '7 days');
        end if;

        -- contact_phones (migration 9043): o segundo telefone da ficha. Número
        -- diferente por organização (a regra "um número, uma ficha" é por
        -- organização, então o mesmo número nas duas também passaria).
        if not exists (select 1 from public.contact_phones where organization_id = v_org) then
          insert into public.contact_phones (organization_id, contact_id, phone_number)
            values (v_org, v_contact,
                    '+55119' || lpad((abs(hashtext(v_org::text)) % 100000000)::text, 8, '0'));
        end if;

        if not exists (select 1 from public.catalog_products where organization_id = v_org) then
          insert into public.catalog_products
            (organization_id, codigo, nome, preco_cents)
            values (v_org, 'RLS-' || v_org::text, 'Produto de invariante', 100);
        end if;

        -- 9222 (#3587, fatia 2): a fonte do catálogo sincronizado. Guarda a URL
        -- que o SERVIDOR busca e o mapeamento de campos — vazar a linha entrega
        -- ao vizinho para onde a instalação faz requisição, que é metade do
        -- caminho para o ERP dele. UMA linha por organização (índice único em
        -- organization_id): o if not exists também é a idempotência das duas
        -- passadas do seed.
        if not exists (select 1 from public.catalog_feed_sources where organization_id = v_org) then
          insert into public.catalog_feed_sources (organization_id, url)
            values (v_org, 'https://rls-invariant.exemplo.test/feed.json');
        end if;

        -- crm_tasks (migration 0210): o que o time combinou fazer, com prazo.
        -- Entra COM o vínculo de lead porque a tarefa presa a um negócio é o
        -- caso que cruza duas tabelas tenant-aware — se a policy vazasse, o
        -- vizinho leria o combinado E o ponteiro para o funil dele.
        -- (sem crase nesta prosa: o bloco inteiro é um template literal de JS.)
        if not exists (select 1 from public.crm_tasks where organization_id = v_org) then
          insert into public.crm_tasks (organization_id, title, lead_id)
            values (v_org, 'RLS invariant task',
                    (select id from public.crm_leads where organization_id = v_org limit 1));
        end if;

        -- migration 9345 (#4058) — a cobrança avulsa do negócio: quanto a
        -- empresa cobra do cliente DELA, com vencimento e estado. Vazar a linha
        -- entrega ao vizinho o que a outra empresa está cobrando, de quem e
        -- quando vence. Nasce pendente porque o CHECK de âncora e o gatilho de
        -- "paga é do servidor" recusariam o contrário — o molde aqui é linha
        -- isolada, não transição de estado (essa vive no arquivo próprio da
        -- cobrança).
        if not exists (select 1 from public.cobrancas_avulsas where organization_id = v_org) then
          insert into public.cobrancas_avulsas
            (organization_id, lead_id, descricao, valor_cents, vencimento)
          values (v_org,
                  (select id from public.crm_leads where organization_id = v_org limit 1),
                  'RLS invariant cobranca', 1000, '2030-01-10');
        end if;

        -- voice_calls (0232): a chamada pendurada na sessão de canal da org.
        -- O wacalls_call_id varia por organizacao porque a tabela tem
        -- unique (organization_id, wacalls_call_id) — mesmo cuidado do endpoint
        -- de push_subscriptions logo abaixo.
        -- (sem crase nesta prosa: o bloco inteiro é um template literal de JS.)
        if not exists (select 1 from public.voice_calls where organization_id = v_org) then
          insert into public.voice_calls
            (organization_id, channel_session_id, contact_id, wacalls_call_id,
             direction, peer_phone, status)
            values (v_org, v_sess, v_contact, 'rls-' || v_org::text,
                    'inbound', '5511900000000', 'ended');
        end if;

        -- org_voice_calls (0236): o opt-in da chamada de voz, uma linha por
        -- organizacao. A PK e o proprio organization_id, entao a semente e
        -- idempotente por construcao — mas o if not exists fica pelo mesmo
        -- motivo das vizinhas: o seed roda duas vezes, uma por org.
        if not exists (select 1 from public.org_voice_calls where organization_id = v_org) then
          insert into public.org_voice_calls (organization_id, enabled)
            values (v_org, false);
        end if;

        if not exists (select 1 from public.push_subscriptions where organization_id = v_org) then
          insert into public.push_subscriptions
            (organization_id, user_id, endpoint, p256dh, auth)
            values (
              v_org,
              case when v_org = '${ORG_A}'::uuid then '${USER_A}'::uuid else '${USER_B}'::uuid end,
              'https://push.example.test/rls-' || v_org::text,
              'p256dh-rls',
              'auth-rls'
            );
        end if;

        -- voip_trunk_settings (migration 0349): credenciais do trunk SIP da
        -- organizacao. PK e o proprio organization_id (um trunk por org), e a
        -- senha cifrada tem o MESMO esquema de ai_provider_credentials -- os
        -- bytea aqui sao so preenchimento minimo pra satisfazer os NOT NULL,
        -- nunca material real.
        if not exists (select 1 from public.voip_trunk_settings where organization_id = v_org) then
          insert into public.voip_trunk_settings
            (organization_id, host, username, password_encrypted, password_iv, password_tag, password_last4, endpoint_name)
            values (v_org, 'sip.rls-invariant.test', 'rls-user', '\\x00'::bytea, '\\x00'::bytea, '\\x00'::bytea, '0000', 'org-' || v_org::text || '-trunk-endpoint');
        end if;

        -- phone_numbers (SIP module, #677): numeros (DID) que a org cadastrou
        -- pra receber ligacoes. 'number' e UNIQUE global, entao cada org
        -- precisa de um valor distinto -- sufixado pelo proprio v_org.
        if not exists (select 1 from public.phone_numbers where organization_id = v_org) then
          insert into public.phone_numbers (organization_id, number, trunk_endpoint)
            values (v_org, 'rls-' || v_org::text, 'trunk-endpoint');
        end if;

        if not exists (select 1 from public.ai_provider_credentials where organization_id = v_org) then
          insert into public.ai_provider_credentials
            (organization_id, provider, label, api_key_encrypted, api_key_iv, api_key_tag, api_key_last4)
            values (v_org, 'anthropic', 'rls-invariant', '\\x00'::bytea, '\\x00'::bytea, '\\x00'::bytea, '0000');
        end if;

        -- ─── o módulo financeiro (migrations 0350-0357) ──────────────────
        --
        -- Dez tabelas que guardam o que a organização fatura, para quem, por
        -- quanto, e quanto cada pessoa levou de comissão. Vazar qualquer uma
        -- entrega ao vizinho o faturamento inteiro: quanto a clínica ao lado
        -- cobra por consulta, quanto o atendente dela ganha, e quais clientes
        -- pagaram. A LEITURA das dez é org-scoped SEM gate de papel (o 'agent'
        -- semeado aqui é controle positivo válido); a ESCRITA exige 'manager'
        -- no catálogo e 'agent' na comanda, e esse segundo eixo NÃO é medido
        -- aqui. (sem crase nesta prosa: o bloco inteiro é um template literal
        -- de JS.)
        select user_id into v_attendant from public.user_organizations
          where organization_id = v_org limit 1;

        if not exists (select 1 from public.financial_accounts where organization_id = v_org) then
          insert into public.financial_accounts (organization_id, name, kind)
            values (v_org, 'RLS Invariant Caixa', 'cash');
        end if;
        select id into v_account from public.financial_accounts
          where organization_id = v_org limit 1;

        if not exists (select 1 from public.account_plans where organization_id = v_org) then
          insert into public.account_plans (organization_id, name, direction)
            values (v_org, 'RLS Invariant Servicos', 'in');
        end if;

        if not exists (select 1 from public.payment_methods where organization_id = v_org) then
          insert into public.payment_methods (organization_id, name, account_id)
            values (v_org, 'RLS Invariant Dinheiro', v_account);
        end if;
        select id into v_method from public.payment_methods
          where organization_id = v_org limit 1;

        -- O tipo de evento é o catálogo de serviços deste produto, e é o alvo
        -- da regra de comissão e do item da comanda.
        select id into v_event_type from public.calendar_event_types
          where organization_id = v_org and slug = 'rls-inv';
        if v_event_type is null then
          insert into public.calendar_event_types (organization_id, name, slug, duration_minutes)
            values (v_org, 'RLS Invariant Servico', 'rls-inv', 30)
            returning id into v_event_type;
        end if;

        if not exists (select 1 from public.commission_rules where organization_id = v_org) then
          insert into public.commission_rules
            (organization_id, attendant_user_id, event_type_id, percent)
            values (v_org, v_attendant, v_event_type, 10);
        end if;

        if not exists (select 1 from public.recurring_entries where organization_id = v_org) then
          insert into public.recurring_entries
            (organization_id, name, account_id, direction, amount_cents, day_of_month)
            values (v_org, 'RLS Invariant Aluguel', v_account, 'out', 100000, 5);
        end if;

        -- A comanda e o que pende dela. Inserida DIRETO, e não por
        -- fn_finalizar_comanda: o que se prova aqui é a cerca da LINHA, e
        -- passar pela função amarraria esta semente ao comportamento dela.
        if not exists (select 1 from public.sales where organization_id = v_org) then
          insert into public.sales
            (organization_id, number, contact_id, attendant_user_id, payment_method_id,
             status, total_cents)
            values (v_org, 1, v_contact, v_attendant, v_method, 'open', 5000);
        end if;
        select id into v_sale from public.sales where organization_id = v_org limit 1;

        if not exists (select 1 from public.sale_items where organization_id = v_org) then
          insert into public.sale_items
            (organization_id, sale_id, event_type_id, description, attendant_user_id,
             unit_price_cents, total_cents, commission_percent)
            values (v_org, v_sale, v_event_type, 'RLS Invariant Servico', v_attendant,
                    5000, 5000, 10);
        end if;
        select id into v_sale_item from public.sale_items where organization_id = v_org limit 1;

        if not exists (select 1 from public.commissions where organization_id = v_org) then
          insert into public.commissions
            (organization_id, sale_item_id, attendant_user_id, percent, amount_cents)
            values (v_org, v_sale_item, v_attendant, 10, 500);
        end if;

        if not exists (select 1 from public.financial_entries where organization_id = v_org) then
          insert into public.financial_entries
            (organization_id, account_id, sale_id, direction, amount_cents, description, origin)
            values (v_org, v_account, v_sale, 'in', 5000, 'RLS invariant recebimento', 'sale');
        end if;

        if not exists (select 1 from public.loyalty_ledger where organization_id = v_org) then
          insert into public.loyalty_ledger
            (organization_id, contact_id, points, reason, sale_id)
            values (v_org, v_contact, 5, 'RLS invariant ponto', v_sale);
        end if;

        -- migration 0372 — a conexão com o PostgreSQL externo. As três colunas
        -- de senha são bytea not null e a cifra é do APP (AES-GCM), não do
        -- banco: aqui vai um envelope QUALQUER, porque o que se mede é a cerca
        -- de organização, não a cifra. O SELECT lido pelo caso abaixo é o da
        -- TABELA-base; a view _safe é security_invoker e herda esta mesma
        -- RLS, então provar a base prova as duas.
        if not exists (select 1 from public.external_db_connections where organization_id = v_org) then
          insert into public.external_db_connections
            (organization_id, label, host, port, database_name, username,
             password_encrypted, password_iv, password_tag,
             receitas)
            values (v_org, 'RLS invariant fonte externa', 'db.invariante.interno', 5432,
                    'outro_crm', 'leitor',
                    '\\x00'::bytea, '\\x000000000000000000000000'::bytea,
                    '\\x00000000000000000000000000000000'::bytea,
                    case when v_org = 'aaaaaaaa-0000-4000-8000-000000000001'::uuid
                      then '[{"id":"00000000-0000-4000-8000-000000000001","receita":"woocommerce-produtos","rotulo":"Invariante loja","descricao":"Apenas org A","fixos":{"prefixo":"wp_"},"ativa":true}]'::jsonb
                      else '[]'::jsonb end);
        end if;

        -- migrations 0374/0375 -- a campanha e quem ela alcancou. A tabela
        -- campaigns NAO entra na lista de TABLES porque nao tem FK para
        -- contacts; as duas que guardam pessoa, sim. channel_session_id e
        -- obrigatorio e reusa a sessao que esta semente ja criou.
        if not exists (select 1 from public.campaigns where organization_id = v_org) then
          -- um id por ORGANIZACAO: o loop roda para as duas, e um uuid sorteado
          -- na declaracao seria o MESMO nas duas voltas (campaigns_pkey).
          v_camp := gen_random_uuid();
          insert into public.campaigns
            (id, organization_id, name, channel_session_id, base_legal, lia_ref)
            values (v_camp, v_org, 'RLS invariant campanha', v_sess,
                    'legitimate_interest', 'LIA-RLS-INVARIANTE');

          insert into public.campaign_recipients
            (organization_id, campaign_id, contact_id, recipient_address, rendered_body)
            values (v_org, v_camp, v_contact, '+5500000000000', 'RLS invariant mensagem');

          insert into public.campaign_suppressions
            (organization_id, contact_id, recipient_address_hash, address_tail, reason)
            values (v_org, v_contact, md5(v_org::text || 'rls-invariante'), '0000', 'RLS invariant');

          -- o texto salvo e o pool de numeros da campanha: as duas sao
          -- tenant-aware e entram na lista abaixo pelo mesmo motivo.
          insert into public.campaign_templates
            (organization_id, name, body)
            values (v_org, 'RLS invariant modelo', 'RLS invariant corpo');

          insert into public.campaign_channel_sessions
            (organization_id, campaign_id, channel_session_id)
            values (v_org, v_camp, v_sess);
        end if;
        -- migration 0448 (metade B2B do #1621): empresa, pessoa que decide, o
        -- vínculo entre as duas e o lote de planilha com a sua linha. A linha
        -- importada guarda o texto cru da planilha (nome e telefone de gente),
        -- e a pessoa é gente: vazar qualquer uma entrega ao vizinho a carteira
        -- de clientes B2B da organização. Select-then-insert: o seed roda uma
        -- vez por organização e cada passada precisa das próprias ids.
        select id into v_empresa from public.companies
          where organization_id = v_org and trade_name = 'RLS invariant empresa';
        if v_empresa is null then
          insert into public.companies (organization_id, trade_name)
            values (v_org, 'RLS invariant empresa') returning id into v_empresa;
        end if;
        select id into v_pessoa from public.people
          where organization_id = v_org and full_name = 'RLS invariant pessoa';
        if v_pessoa is null then
          insert into public.people (organization_id, full_name)
            values (v_org, 'RLS invariant pessoa') returning id into v_pessoa;
        end if;
        insert into public.company_people (organization_id, company_id, person_id)
          values (v_org, v_empresa, v_pessoa)
          on conflict (company_id, person_id) do nothing;
        select id into v_lote from public.import_batches
          where organization_id = v_org and filename = 'rls-invariant.csv';
        if v_lote is null then
          insert into public.import_batches (organization_id, filename)
            values (v_org, 'rls-invariant.csv') returning id into v_lote;
        end if;
        insert into public.import_rows (organization_id, batch_id, row_number, raw_data)
          values (v_org, v_lote, 2, '{"nome": "RLS invariant"}'::jsonb)
          on conflict (batch_id, row_number) do nothing;

        -- migration 0626 (#2388): a janela de manutencao de conexoes. Vazar a
        -- linha entrega ao vizinho os horarios em que o outro vai mexer nas
        -- conexoes dele e o canal alvo da janela — e a retomada programada
        -- passaria a ser do vizinho. Select-then-insert, como as irmas acima.
        if not exists (select 1 from public.channel_schedules where organization_id = v_org) then
          insert into public.channel_schedules
            (organization_id, channel_session_id, starts_at, ends_at)
          values
            (v_org, v_sess, timestamptz '2030-01-01 03:00:00+00', timestamptz '2030-01-01 05:00:00+00');
        end if;

        -- migration 0730 (#3025, fatia 1): a meta mensal da empresa por
        -- indicador. A leitura e org-scoped sem gate de papel, entao o agent
        -- semeado e controle positivo legitimo; a escrita exige manager e e
        -- medida na action (fora desta lista, pelo mesmo eixo de
        -- catalog_products). pipeline_id fica nulo nesta semente: e a meta
        -- da EMPRESA, o escopo da fatia 1.
        if not exists (select 1 from public.crm_metas where organization_id = v_org) then
          insert into public.crm_metas
            (organization_id, periodo, indicador, alvo, created_by)
          values
            (v_org, date_trunc('month', current_date)::date, 'vendas_ganhas', 20,
             (select uo.user_id from public.user_organizations uo
               where uo.organization_id = v_org limit 1));
        end if;

        -- migration 9449 (#5087): a venda registrada. A leitura e org-scoped
        -- sem gate de papel; a escrita nao e concedida a authenticated (so a
        -- rota /api/v1/vendas, pelo admin). A semente fica so no contato: o
        -- valor do negocio pelas vendas e medido em outro invariante.
        if not exists (select 1 from public.vendas_registradas where organization_id = v_org) then
          insert into public.vendas_registradas (organization_id, contact_id, valor_cents, data)
            values (v_org, v_contact, 18000, current_date);
        end if;

        -- migration 0692 (#2041): o historico do rodizio da acao assign_owner.
        -- Semeado pelo ESCRITOR de producao (a funcao), com uma regra cuja fila
        -- e o usuario semeado (agent, elegivel). A leitura e org-scoped sem gate
        -- de papel, entao o agent e controle positivo legitimo; a escrita nao e
        -- concedida a authenticated (medido em rodizio-da-acao-atribuir.test.ts).
        if not exists (select 1 from public.automation_rodizio_atribuicoes where organization_id = v_org) then
          insert into public.automation_rules (organization_id, name, trigger_event, actions)
          select v_org, 'RLS invariant rodizio', 'lead.created',
                 jsonb_build_array(jsonb_build_object('type', 'assign_owner', 'config',
                   jsonb_build_object('modo', 'rodizio', 'fila',
                     jsonb_build_array(jsonb_build_object('user_id', uo.user_id, 'pausado', false)))))
            from public.user_organizations uo
           where uo.organization_id = v_org
           limit 1
          returning id into v_regra;
          perform public.fn_automation_rodizio_atribuir(v_org, v_regra,
            (select id from public.crm_leads where organization_id = v_org limit 1));
        end if;

        -- migration 0721 (#2869): o traco do turno do agente. Semeado pelo
        -- harness (service_role) com a chave da PREVIA: a linha de turno real
        -- exige job_id, e um job de verdade nao cabe numa semente que roda
        -- duas vezes. A leitura e org-scoped sem gate de papel -- o agent
        -- semeado e controle positivo legitimo (quem investiga o turno na tela
        -- e a equipe) --, e a escrita e so do motor: a sessao tem so select.
        if not exists (select 1 from public.agent_turn_traces where organization_id = v_org) then
          insert into public.agent_turn_traces
            (organization_id, preview_run_id, conversation_id, contact_id, is_dry_run, status, messages_sent)
          values (v_org, 'rls-invariant-' || v_org::text, v_conv, v_contact, true, 'completed', 0);
        end if;

        -- migration 9409 (#4058, fatia 1): o gateway de pagamento PROPRIO da
        -- organizacao. Vazar a linha entrega ao vizinho qual conta recebe o
        -- dinheiro da empresa e o last4 da chave. A leitura e org-scoped sem
        -- gate de papel (a tela de cobranca precisa saber se ha gateway), e a
        -- escrita exige admin -- esse segundo eixo NAO e medido aqui.
        if not exists (select 1 from public.organization_payment_gateways where organization_id = v_org) then
          insert into public.organization_payment_gateways
            (organization_id, provider, mode, api_key_encrypted, api_key_iv, api_key_tag,
             api_key_last4, webhook_secret_encrypted, webhook_secret_iv, webhook_secret_tag,
             webhook_secret_last4)
          values
            (v_org, 'stripe', 'teste', '\\x00'::bytea, '\\x00'::bytea, '\\x00'::bytea,
             '0000', null, null, null, null);
        end if;

        -- migration 9312 (#3509, degrau 1) -- o recebimento do cliente final
        -- registrado na conversa. A semente usa v_conv (a policy de leitura confere
        -- o par conversa/organizacao) e o estado 'pendente', unico que nao exige
        -- pago_em nem external_id.
        if not exists (select 1 from public.pagamento_recebimentos where organization_id = v_org) then
          insert into public.pagamento_recebimentos
            (organization_id, conversation_id, provedor, aviso_token_hash, valor_cents, status)
          values (v_org, v_conv, 'infinitepay',
                  encode(sha256(convert_to('rls-invariant-' || v_org::text, 'UTF8')), 'hex'), 15000, 'pendente');
        end if;

        -- 9419 (#3764, fatia 1) — a identidade de rede social do contato.
        -- Vazar a linha entrega ao vizinho o perfil de uma pessoa que não é
        -- cliente dele. O identificador é distinto por organização porque o
        -- unique é (organization_id, canal, identificador).
        if not exists (select 1 from public.contact_identities where organization_id = v_org) then
          insert into public.contact_identities (organization_id, contact_id, canal, identificador)
          values (v_org, v_contact, 'instagram', 'rls_invariant_' || right(v_org::text, 1));
        end if;

        -- migration 9386 (#4612) -- a tabela de valores de negociacao e um
        -- procedimento dela, com partida e limite. Leitura org-scoped sem gate de
        -- papel (quem negocia precisa do preco); a escrita nao e concedida a
        -- authenticated (medido em tabela-de-valores-negociacao.test.ts).
        if not exists (select 1 from public.tabelas_de_valores where organization_id = v_org) then
          insert into public.tabelas_de_valores (organization_id, nome)
          values (v_org, 'RLS invariant');
        end if;
        if not exists (select 1 from public.tabela_de_valores_itens where organization_id = v_org) then
          insert into public.tabela_de_valores_itens
            (organization_id, tabela_id, codigo, descricao, valor_brl_partida_cents, valor_brl_limite_cents)
          select v_org, t.id, '1010', 'RLS invariant', 10000, 15000
            from public.tabelas_de_valores t
           where t.organization_id = v_org
           limit 1;
        end if;

        -- migration 9336 (#3118) -- a mensagem agendada da conversa semeada.
        if not exists (select 1 from public.mensagens_agendadas where organization_id = v_org) then
          insert into public.mensagens_agendadas
            (organization_id, conversation_id, contact_id, channel_session_id, body, scheduled_at)
          values (v_org, v_conv, v_contact, v_sess, 'rls invariant probe', now() + interval '1 day');
        end if;

        -- migration 9473 (#4431, repetição) -- o desfecho de uma ocorrência da série.
        -- Sem linha semeada o controle positivo ficaria sem prova: 0 >= 1 nunca passaria.
        if not exists (select 1 from public.mensagens_agendadas_envios where organization_id = v_org) then
          insert into public.mensagens_agendadas_envios
            (organization_id, agendamento_id, conversation_id, prevista_para, status, motivo)
          select v_org, a.id, v_conv, now(), 'cancelada', 'numero_desconectado'
            from public.mensagens_agendadas a
           where a.organization_id = v_org
           limit 1;
        end if;
      end loop;
    end
    $seed$;
  `);
});

/**
 * ⚠️ LISTA FIXA — tabela tenant-aware nova que NÃO entrar aqui passa verde sem
 * RLS. Não existe varredura genérica do tipo "toda tabela com organization_id
 * tem relrowsecurity = true"; quem cria tabela nova acrescenta a linha aqui, no
 * MESMO commit da migration.
 *
 * E conferir o catálogo (`relrowsecurity`, `pg_policy` contendo o nome da
 * função) NÃO substitui este percurso: policy que diga
 * `organization_id in (select fn_user_org_ids()) or true` satisfaz as duas
 * checagens de catálogo e devolve a org inteira do vizinho. Medido — ver o
 * cabeçalho do caso de `contact_field_proposals` abaixo.
 */
export const TABLES = [
  // migration 9678 (#4075) — comentário público do Instagram como fato do CRM.
  "channel_comments",
  // migration 9336 (#3118, primeira parte) — a mensagem agendada na conversa. A
  // leitura exige a conversa visível pela sessão; a semente usa v_conv, sem dono,
  // que o agent semeado enxerga (visibility_mode padrão).
  "mensagens_agendadas",
  // migration 9473 (#4431) — o histórico por ocorrência da série. A leitura segue a
  // conversa pela RLS da sessão (policy com fn_user_org_ids e conversa visível).
  "mensagens_agendadas_envios",
  "conversations",
  "messages",
  "contacts",
  "crm_leads",
  "org_memory_versions",
  "org_memory_entries",
  "skill_activations",
  "ai_routers",
  "ai_router_decisions",
  "knowledge_searches",
  // migration 0123 (spec 17 §4b) — guarda e-mail/telefone ditos na conversa.
  "contact_field_proposals",
  // migration 0142 — a escolha de camadas de segurança da organização. Entrou aqui
  // depois de uma auditoria medir que ela NÃO tinha prova comportamental nenhuma:
  // o teste de schema dela conecta como `postgres` (rolbypassrls = t), e com a policy
  // sabotada para `... or true` a suíte seguia 31/31 verde num banco em que o vizinho
  // lia e escrevia. É o modo de falha que o aviso acima descreve, encontrado vivo.
  "org_guardrail_layers",
  "push_subscriptions",
  // migration 0204 — o catálogo de produtos da loja. A leitura é org-scoped sem
  // gate de papel (o `agent` semeado aqui precisa ler para atender), e a ESCRITA
  // exige `manager` — esse segundo eixo é medido em
  // `tests/invariants/catalogo-so-gestor-muda-preco.test.ts`, não aqui.
  "catalog_products",
  // migration 9222 (#3587, fatia 2) — a fonte do catálogo sincronizado: a URL
  // do feed da revenda e o mapeamento de campos. A LEITURA é org-scoped sem
  // gate de papel (o `agent` semeado é controle positivo legítimo: a tela de
  // catálogo mostra a fonte para quem atende); a ESCRITA exige `manager`, e
  // esse segundo eixo NÃO é medido aqui — mesmo eixo separado de
  // `catalog_products` acima.
  "catalog_feed_sources",
  // migration 0210 — as tarefas do CRM. A leitura é org-scoped sem gate de papel
  // (o `viewer` precisa ver o que o time combinou); a ESCRITA exige `agent`, e
  // esse segundo eixo NÃO é medido aqui — o usuário semeado é `agent`, então o
  // controle positivo passaria por acerto. Quem mede a escrita é a rota, em
  // `tests/unit/tarefas-rota-nao-tem-porta-dos-fundos.test.ts`.
  "crm_tasks",
  // migration 0464 — a proposta comercial. Read/write org-scoped sem gate de
  // papel além de fn_role_at_least('agent'); o gate de ENVIO (manager) é
  // medido na rota, não aqui (mesmo eixo separado de catalog_products acima).
  "crm_proposals",
  // crm_proposal_items tem organization_id próprio, com trigger de
  // consistência contra crm_proposals.organization_id. Confirmado com o
  // insert do seed acima, que usa a mesma org nos dois lados.
  "crm_proposal_items",
  // 0227 — texto de sugestões: org + visibilidade da conversa por authenticated.
  "ai_reply_drafts",
  // migration 0349 — credenciais do trunk SIP por organizacao. Leitura e
  // qualquer membro da org (a tela de originar chamada precisa saber SE
  // existe trunk configurado); a ESCRITA exige admin (mesmo nivel de
  // ai_provider_credentials) e NAO e medida aqui.
  "voip_trunk_settings",
  // migration 9222 (#4058, fatia 1) — o gateway de pagamento PROPRIO da
  // organizacao: qual conta recebe o dinheiro dela. A leitura e org-scoped sem
  // gate de papel (a tela de cobranca precisa saber se ha gateway); a ESCRITA
  // exige admin e NAO e medida aqui (sessao semeada e `agent`).
  "organization_payment_gateways",
  // phone_numbers (SIP module, #677): numeros (DID) que recebem ligacao.
  // Leitura/escrita org-scoped (sem segundo eixo medido aqui -- ver a nota
  // de DIVIDA_RBAC_CONHECIDA em rbac-config-ia-canais.test.ts).
  "phone_numbers",
  // 0232/0235 — chamada de voz. Guarda `peer_phone` (telefone da outra ponta) e
  // `owner_user_id` (quem atendeu): vazar a linha entrega ao vizinho com quem a
  // organização falou, quando, por quanto tempo e por meio de quem. A policy
  // nasceu SEM o `for all` explícito, e o comportamento casava com o nome
  // `_all` por default do Postgres, não por declaração — a 0235 a reescreve e
  // este é o caso que mede a reescrita pelo desfecho.
  "voice_calls",
  // migration 0236 — o opt-in por organizacao da chamada de voz. Guarda quem
  // aceitou o risco do segundo aparelho vinculado: vazar entre organizacoes
  // diria a uma empresa quem, na outra, ligou a feature e quando.
  "org_voice_calls",
  // migration 0207 — as credenciais de IA da organização. A 0150 apagou a policy
  // de leitura por organização sem que nada acusasse, e a 0207 a restaurou; esta
  // linha é o que passa a acusar se ela sumir de novo (issue #545). A leitura é
  // org-scoped sem gate de papel, então o `agent` semeado serve de controle
  // positivo. O SELECT de `authenticated` é por COLUNA, sem as colunas cifradas:
  // a contagem abaixo usa só `organization_id` e mede o que um membro enxerga.
  "ai_provider_credentials",
  // migration 0281 — a conversa interna da equipe com a IA sobre um caso. `body`
  // é texto livre que descreve uma pessoa identificável do OUTRO tenant, e a
  // leitura é o único comando que a tabela concede a `authenticated` (a escrita
  // é do servidor). Ver a armadilha do seed, escrita ao lado da semente: o
  // controle positivo depende de a conversa semeada estar SEM dono.
  "agent_case_chat_messages",
  // migration 0291 — a passagem do atendimento para uma pessoa. `body` é a
  // narrativa que a IA escreveu sobre um cliente identificável do OUTRO tenant,
  // e `notes` guarda as palavras LITERAIS dele. Mesmo desenho da vizinha acima:
  // leitura é o único comando concedido a `authenticated`, a escrita é do
  // servidor, e a MESMA armadilha de seed vale aqui — o controle positivo só
  // passa porque a conversa semeada está sem dono e o default de
  // `visibility_mode` é `own_and_unassigned`. O eixo de visibilidade entre
  // atendentes da MESMA organização é medido em
  // `passagem-isolamento-e-visibilidade.test.ts`, com `visibility_mode = 'own'`.
  "passagens_de_atendimento",
  // migrations 0350-0357 — o módulo financeiro. As dez guardam o faturamento
  // da organização: quanto ela cobra, de quem recebeu, quem atendeu e quanto
  // cada pessoa levou de comissão. Vazar uma linha entrega ao vizinho o preço
  // praticado e a carteira de clientes — é o dado comercial mais sensível que
  // este produto grava, e o único dos dois lados (dinheiro E pessoa).
  //
  // A LEITURA das dez é org-scoped sem gate de papel, então o `agent` semeado
  // aqui é controle positivo legítimo. A ESCRITA tem um segundo eixo que NÃO é
  // medido nesta lista: `manager` no catálogo (0350/0357) e `agent` na comanda
  // (0351). Quem for medir a escrita precisa de um usuário `viewer`, que este
  // seed não tem.
  "financial_accounts",
  "payment_methods",
  "account_plans",
  "sales",
  "sale_items",
  "commission_rules",
  "commissions",
  "financial_entries",
  "loyalty_ledger",
  "recurring_entries",
  // migration 0372 — a conexão com um PostgreSQL de OUTRO sistema (recorte do
  // PR #1130, de @vgamkt). Vazar a linha entrega ao vizinho o host, a porta, o
  // banco e o USUÁRIO do sistema interno dele: metade de uma credencial, e o
  // mapa de por onde entrar. A senha em si não sai nem para o dono (as três
  // colunas cifradas só existem na tabela-base; a tela lê a view `_safe`).
  //
  // Cabe neste molde porque a policy de SELECT é org-scoped SEM gate de papel
  // — qualquer membro vê a lista, decisão do dono —, então o `agent` semeado
  // aqui é controle positivo legítimo. A ESCRITA tem um segundo eixo que este
  // seed NÃO mede: a policy `for all` exige `fn_role_at_least(org,'admin')`, e
  // provar isso pediria um usuário abaixo de admin escrevendo. Fica declarado
  // em vez de parecer coberto.
  "external_db_connections",
  // 0772 (#3316) — a fila de proposta de campo do card lida num documento. A
  // leitura é org-scoped + vínculo com o negócio (a policy de select cobra a FK
  // coerente com a org); a ESCRITA (policy `for all`) cobra
  // fn_role_at_least('agent') e é medida em
  // `tests/unit/capacidade-alcancavel-pelo-agente.test.ts`, não aqui. O seed
  // acima grava uma linha real nos DOIS tenants.
  "lead_field_proposals",
  // ⚠️ `webhook_lead_captures` (migration 0174) NÃO entra nesta lista, e a
  // ausência é deliberada: a policy dela exige `manager`, e o usuário semeado
  // aqui é `agent` — o controle positivo falharia por ACERTO, e a "correção"
  // natural seria afrouxar a policy para caber no molde. A prova dela vive em
  // `tests/invariants/historico-de-captacao-rls.test.ts`, que mede as duas
  // direções MAIS o gate de papel (o `viewer` que não lê o formulário).
  // migrations 0374/0375 — a campanha guarda o que foi DITO à pessoa
  // (`rendered_body`) e o endereço para onde foi. Entram aqui no MESMO commit
  // da migration, como a nota acima exige.
  "campaign_recipients",
  "campaign_suppressions",
  "campaigns",
  "campaign_templates",
  "campaign_channel_sessions",
  // migration 0419 (issue #1611) — o rascunho sugerido por integração. Guarda o
  // TEXTO que um outro sistema escreveu sobre uma pessoa da conversa, antes de
  // alguém clicar em enviar: vazar a linha entregaria ao vizinho a mensagem que
  // a empresa ainda não mandou. A leitura é da SESSÃO do atendente (a caixa de
  // entrada abre por `?rascunho=`), então o `agent` semeado aqui é controle
  // positivo legítimo e a policy `for all` cobre também o UPDATE do consumo.
  "conversation_drafts",
  // migration 0448 (metade B2B do #1621) — as cinco tabelas do módulo de
  // empresas. Leitura org-flat; a escrita por papel (manager cria, agent
  // edita) é medida em tests/invariants/companies-people-rls.test.ts.
  "companies",
  "people",
  "company_people",
  "import_batches",
  "import_rows",
  // migration 0626 (#2388) — a janela de manutenção de conexões: horários e
  // canal alvo. Leitura org-flat (o dono enxerga as próprias janelas na tela
  // de Conexões); a escrita é do admin e do servidor, e o cron aplica pela
  // RPC. Vazar a linha entrega ao vizinho quando o outro vai mexer nas
  // conexões dele — e a retomada programada passaria a ser do vizinho.
  "channel_schedules",
  // migration 0665 (#2796, fatia 1) — o vínculo versão↔número: em quais números
  // uma versão de agente atende. A LEITURA é org-scoped pela policy `select`
  // (fn_user_org_ids) sem gate de papel, então o `agent` semeado é controle
  // positivo legítimo; a ESCRITA é `for all` com fn_role_at_least(admin),
  // medida em vinculo-do-agente-ao-numero.test.ts. O número PRINCIPAL segue em
  // ai_agent_versions.channel_session_id — esta tabela só acrescenta vínculos.
  "ai_agent_version_channels",
  // migration 0692 (#2041) — o histórico do rodízio da ação "Atribuir a um
  // atendente": quem recebeu cada lead e em que posição da fila. Vazar a linha
  // entrega ao vizinho quem atende qual negócio e o ritmo de distribuição da
  // equipe. A LEITURA é org-scoped sem gate de papel (o `agent` semeado é
  // controle positivo legítimo); a ESCRITA não é concedida a `authenticated` —
  // só a função `fn_automation_rodizio_atribuir`, com service_role, grava. Esse
  // segundo eixo é medido em rodizio-da-acao-atribuir.test.ts.
  "automation_rodizio_atribuicoes",
  // migration 0721 (#2869) — o traço do turno do agente: o que aconteceu numa
  // execução (ferramentas chamadas, skills ativadas, custo, erro). Vazar a linha
  // entrega ao vizinho o texto do erro e os ids das fontes de conhecimento do
  // outro. A LEITURA é org-scoped sem gate de papel (o `agent` semeado é
  // controle positivo legítimo: quem investiga o turno é a equipe); a ESCRITA é
  // só do motor, e `authenticated` tem só `select` (o molde da 0692).
  "agent_turn_traces",
  // migration 0730 (#3025, fatia 1) — a meta mensal da empresa por indicador.
  // Vazar a linha entrega ao vizinho o alvo que a outra empresa combinou com o
  // time e o percentual que ela persegue: é o número pelo qual o dono cobra o
  // próprio time. A LEITURA é org-scoped sem gate de papel (a tela de
  // Desempenho mostra a meta da empresa a qualquer membro), então o `agent`
  // semeado aqui é controle positivo legítimo. A ESCRITA tem um segundo eixo
  // que este seed NÃO mede: exige `manager` (a policy `for all` chama
  // fn_role_at_least), e provar isso pediria um usuário abaixo de manager
  // escrevendo — mesmo eixo separado de `catalog_products` e
  // `external_db_connections`.
  "crm_metas",
  // migration 9449 (#5087) — a venda registrada no negócio ou no contato: valor,
  // dia, tags e observação (texto livre sobre o cliente). Vazar entrega ao
  // vizinho quanto e quando a outra empresa vendeu. Leitura org-scoped sem gate
  // de papel; a escrita só pela rota (authenticated não tem INSERT).
  "vendas_registradas",
  // migration 9043 — o segundo telefone da ficha (Spec 31 B1). Leitura por
  // organização; a escrita exige `agent`, o papel semeado aqui.
  "contact_phones",
  // migration 9419 — as identidades de rede social do contato (#3764, fatia 1):
  // os perfis de Instagram e Facebook que levam à MESMA ficha. Leitura por
  // organização; a escrita exige `agent` (mesmo piso da 9043), e o eixo do
  // `viewer` é medido em `identidades-do-contato.test.ts`.
  "contact_identities",
  // migration 9345 (#4058) — a cobrança avulsa do negócio. Guarda o que a
  // empresa cobra do cliente DELA (valor, vencimento, estado). A leitura é
  // org-scoped sem gate de papel (quem atende precisa ver o que foi cobrado),
  // então o `agent` semeado é controle positivo legítimo. A ESCRITA tem um
  // segundo eixo que este molde NÃO mede — `agent` em pendente, `manager` para
  // apagar, e "paga" só pelo servidor; os três vivem em
  // `tests/invariants/cobranca-avulsa-do-negocio.test.ts`, porque são transição
  // de estado e âncora de outro tenant, não contagem de linha.
  "cobrancas_avulsas",
  // ⚠️ `cobranca_assinaturas` (migration 0583) NÃO entra nesta lista, pelo mesmo
  // motivo de `webhook_lead_captures`: a leitura é só do `admin` e o usuário
  // semeado aqui é `agent`, então o controle positivo falharia por ACERTO. A
  // prova vive em `tests/invariants/cobranca-isolamento.test.ts`.
  // migration 9312 (#3509, degrau 1) — o recebimento do cliente final. A
  // leitura é org-scoped E exige o par conversa/organização. A escrita é só do
  // servidor; quem mede isso é `pagamento-recebimentos-escrita-so-do-servidor.test.ts`.
  "pagamento_recebimentos",
  // migration 9386 (#4612, fatia 1) — a tabela de valores de negociação e os
  // procedimentos dela. Vazar a linha entrega ao vizinho o preço de partida E o
  // LIMITE até onde a outra empresa aceita ir — o número que ela negocia para
  // esconder. A LEITURA é org-scoped sem gate de papel (o `agent` semeado é
  // controle positivo legítimo); a ESCRITA é só do servidor, e a recusa a
  // `authenticated` é medida em `tabela-de-valores-negociacao.test.ts`.
  "tabelas_de_valores",
  "tabela_de_valores_itens",
  // ⚠️ As quatro tabelas das agências (migrations 9373–9379, #4034) NÃO entram
  // nesta lista, pelo mesmo motivo de `cobranca_assinaturas`: a leitura de
  // `agencia_configuracoes` e `agencia_clientes` só existe para o `admin` direto
  // de agência habilitada COM o módulo `agencias` ligado, e `agencia_sessoes` e
  // `agencia_criacoes` não têm policy nenhuma (só o servidor). O `agent` semeado
  // aqui leria 0 nas duas direções, e o controle positivo falharia por ACERTO. A
  // prova, com TRÊS organizações (agência, cliente vinculado e cliente sem
  // vínculo), vive em `tests/invariants/agencias.test.ts`.
] as const;

describe("RLS tenant isolation (fn_user_org_ids pattern)", () => {
  for (const table of TABLES) {
    it(`user of org A reads 0 rows of org B in ${table}`, () => {
      const crossTenant = countAs(
        USER_A,
        `select count(*) from public.${table} where organization_id = '${ORG_B}';`,
      );
      expect(crossTenant).toBe(0);
    });

    it(`user of org A still reads their own org rows in ${table} (positive control)`, () => {
      const ownRows = countAs(
        USER_A,
        `select count(*) from public.${table} where organization_id = '${ORG_A}';`,
      );
      expect(ownRows).toBeGreaterThanOrEqual(1);
    });
  }

  it("ai_reply_drafts: org B lê sua sugestão e não lê a de A (direção inversa)", () => {
    expect(countAs(USER_B,
      `select count(*) from public.ai_reply_drafts where organization_id = '${ORG_B}';`,
    )).toBeGreaterThanOrEqual(1);
    expect(countAs(USER_B,
      `select count(*) from public.ai_reply_drafts where organization_id = '${ORG_A}';`,
    )).toBe(0);
  });

  it("external_db_connections: org B lê 0 linhas de org A (cross-tenant, RLS)", () => {
    // A pergunta certa: USER_B (agent da org B) tentando ler a linha de org A
    // na tabela-base. Sem RLS isso vazaria; com RLS é 0. Ler a própria org B
    // com `[]` dá 0 sem RLS — não prova nada.
    const crossTenant = countAs(USER_B,
      `select count(*) from public.external_db_connections
       where organization_id = '${ORG_A}';`);
    expect(crossTenant).toBe(0);

    // Controle positivo: USER_A lê a própria linha na tabela-base (≥ 1, pois
    // a semente a gravou com receitas não vazias).
    const own = countAs(USER_A,
      `select count(*) from public.external_db_connections
       where organization_id = '${ORG_A}';`);
    expect(own).toBeGreaterThanOrEqual(1);
  });

  it("external_db_connections_safe: receitas não sai pela view, receitas_count sim", () => {
    // A coluna `receitas` NÃO existe na view _safe (D3 da Spec 23 / D3 da Spec 25).
    const colunas = sql(`
      select column_name from information_schema.columns
      where table_schema = 'public' and table_name = 'external_db_connections_safe'
      order by ordinal_position;
    `);
    const nomes = colunas.split("\n").map((l) => l.trim()).filter(Boolean);
    expect(nomes).not.toContain("receitas");
    expect(nomes).toContain("receitas_count");
  });

  it("external_db_connections_safe: org B lê 0 de org A; org A lê receitas_count ≥ 1", () => {
    // Cross-tenant na view: USER_B não vê a linha de org A.
    const crossTenant = countAs(USER_B,
      `select count(*) from public.external_db_connections_safe
       where organization_id = '${ORG_A}';`);
    expect(crossTenant).toBe(0);

    // Controle positivo: USER_A vê `receitas_count` da própria linha na view.
    const countA = countAs(USER_A,
      `select receitas_count from public.external_db_connections_safe
       where organization_id = '${ORG_A}';`);
    expect(Number(countA)).toBeGreaterThanOrEqual(1);
  });

  it("ai_reply_drafts: os dois tenants têm linhas antes de testar as cercas", () => {
    expect(Number(sql(
      `select count(distinct organization_id) from public.ai_reply_drafts where organization_id in ('${ORG_A}','${ORG_B}');`,
    ))).toBe(2);
  });

  it("superuser sees both orgs (seed sanity: cross-tenant rows really exist)", () => {
    const total = Number(
      sql(
        `select count(distinct organization_id) from public.contacts where organization_id in ('${ORG_A}','${ORG_B}');`,
      ),
    );
    expect(total).toBe(2);
  });
});
