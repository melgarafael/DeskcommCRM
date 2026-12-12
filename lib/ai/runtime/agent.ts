/**
 * @deprecated Fase 0 da convergência (spec 2026-07-23): fora do caminho quente.
 * O runtime canônico é lib/agent-engine (workers/agent-worker). Remoção física
 * planejada após um ciclo de estabilidade. Não adicionar features aqui.
 *
 * `runAgent({ runId, override? })` — heart of EPIC-13 (S-13.08).
 *
 * Sequence (Spec 10 §6):
 *   1. Load run + version + decrypt credential
 *   2. Sentinel keyword check on inbound → finalizeHandoff('keyword_match')
 *   3. Mint ephemeral api_token + setup MCP context
 *   4. Build tool set (in-process bridge to lib/mcp/tools)
 *   5. Load history sliding window
 *   6. generateText with stopWhen=[stepCountIs(maxSteps), budgetGuard]
 *   7. Detect handoff signal → finalizeHandoff('agent_invoked_tool')
 *   8. !dry_run → outbound message via sendMessageHandler (canal da sessão)
 *   9. finalizeRun
 *  10. revoke ephemeral token (always)
 *
 * Robustness:
 *   - Try/catch global: any throw → finalizeRun('failed', error_message=...).
 *   - Dry-run path bypasses concurrency unique guard, channel dispatch, outbound row.
 *   - Plaintext API keys are never logged.
 */
import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { generateText, stepCountIs, streamText, type LanguageModel, type StopCondition, type ToolSet } from "ai";

// Fonte única do endpoint — a mesma constante que o registry de produção usa.
// Repetir a URL aqui criaria dois lugares para consertar quando ela mudar.
import {
  AIMLAPI_ENDPOINT,
  cabecalhosDeAtribuicaoOpenRouter,
  DEEPSEEK_ENDPOINT,
  fetchDoProvedor,
  OPENAI_CODEX_ENDPOINT,
  OPENROUTER_ENDPOINT,
  REQUESTY_ENDPOINT,
} from "@/lib/agent-engine/edge/llm/providers";
import { CredentialUnavailableError, loadCredential } from "@/lib/ai/credentials";
import { lerLoginCodexRenovandoSeProxima } from "@/lib/ai/credenciais/login-codex";
import { lerLoginGeminiRenovandoSeProxima } from "@/lib/ai/credenciais/login-gemini";
import { PROVEDOR_GEMINI_ASSINATURA, PROVEDOR_POR_ASSINATURA } from "@/lib/ai/pontos/provedores";
import { criarFetchDoCodeAssist } from "@/lib/ai/runtime/code-assist-transport";
import { PROVEDOR_DE_RESERVA_DA_ASSINATURA } from "@/lib/ai/pontos/reserva-da-assinatura";
import { fetchParaDestinoDaOrganizacao } from "@/lib/automation/destinos-internos-autorizados";
import { decidirElegibilidadeDaConversaViaSupabase } from "@/lib/ai/elegibilidade/consulta-supabase";
import { ttlDaAutorizacaoMs } from "@/lib/ai/elegibilidade/gate";
import { createAdminClient } from "@/lib/supabase/admin";
import { enderecoDaUltimaRecebida } from "@/lib/channels/endereco-da-ultima-recebida";
import { audit } from "@/lib/audit";
import type { McpAuthResult } from "@/lib/mcp/auth";
import type { McpContext } from "@/lib/mcp/types";
import { computeCostCents } from "./cost";
// O par (provedor, modelo) é a MESMA régua de todos os caminhos de execução
// (seam, pontos, mídia, embedding e aqui) — issue #2377.
import { ParProvedorModeloInvalidoError, validarParProvedorModelo } from "@/lib/ai/par-provedor-modelo";
import { finalizeRun } from "./finalize";
import { sendFinalResponse } from "./finalize";
import { finalizeHandoff } from "./handoff";
import { loadHistoryWithBudget } from "./history";
import { mintEphemeralToken, revokeEphemeralToken } from "./mcp_token";
import { carregarServidorMcpExternoDoTurno } from "@/lib/mcp/servidor-externo/carregar";
import { carregarServidoresDoAgenteNoTurno } from "@/lib/mcp/servidor-externo/do-agente/carregar";
import { pickToolsFromMcp, type RuntimeHandoffSignal } from "./tools";
import { modulosLigados } from "@/lib/instalacao/modulos";
import { capacidadesDaOrganizacao } from "@/lib/organizacao/capacidades";
import { serializeSteps } from "./serialize";
import {
  CHANNEL_SESSION_REF_COLUMNS,
  DEFAULT_CHANNEL_PROVIDER,
  getAdapter,
  resolveSessionRef,
  type ChannelSessionRef,
} from "@/lib/channels";

export interface RunAgentInput {
  runId: string;
  /** Optional override for test mode invocations from /ai/agents/:id/versions/:vid/test. */
  override?: {
    sampleMessage?: string;
    sampleContact?: { name?: string; phone?: string };
  };
}

export interface RunAgentResult {
  run_id: string;
  status: "completed" | "failed" | "aborted" | "handoff" | "skipped";
  final_text?: string;
  tool_calls?: ReturnType<typeof serializeSteps>;
  tokens_in?: number;
  tokens_out?: number;
  cost_cents?: number | null;
  latency_ms?: number;
  steps_count?: number;
  abort_reason?: string;
  error_code?: string;
  error_message?: string;
  would_send_to?: { session: string | null; chat_id: string | null };
}

interface RunRow {
  id: string;
  organization_id: string;
  agent_id: string;
  agent_version_id: string;
  conversation_id: string | null;
  contact_id: string | null;
  channel_session_id: string | null;
  inbound_message_id: string | null;
  status: string;
  is_dry_run: boolean;
}

interface VersionRow {
  id: string;
  organization_id: string;
  agent_id: string;
  system_prompt: string;
  provider: string;
  model: string;
  credential_id: string | null;
  tool_ids: string[];
  channel_session_id: string;
  max_steps: number;
  token_budget: number;
  cost_budget_cents: number;
  history_message_window: number;
  history_token_window: number;
  handoff_keywords: string[];
  handoff_tool_enabled: boolean;
  created_by: string | null;
}

interface AgentRow {
  id: string;
  organization_id: string;
  created_by: string | null;
  config?: { mcp_externo_no_atendimento?: unknown } | null;
}

function buildSentinelRegex(keywords: string[]): RegExp | null {
  const cleaned = keywords.filter((k) => typeof k === "string" && k.trim().length > 0);
  if (cleaned.length === 0) return null;
  const escaped = cleaned.map((k) => k.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`(${escaped.join("|")})`, "i");
}

/**
 * Builds the LM directly against the provider's own API using the org's BYOK
 * credential (`ai_provider_credentials`, decrypted by `loadCredential`).
 *
 * NOT routed through Vercel AI Gateway (`createGateway`): the Gateway
 * authenticates the CALLER with a Vercel-issued `AI_GATEWAY_API_KEY`, then
 * uses Vercel's own configured provider keys — it does not accept a tenant's
 * raw Anthropic/OpenAI/Google key as a substitute credential. Passing
 * `credentialApiKey` to `createGateway({ apiKey })` always failed with
 * "Unauthenticated. Configure AI_GATEWAY_API_KEY or use a provider module.",
 * which is exactly what this does — a direct provider module per `provider`.
 */
/**
 * Exportada por causa do invariante: este switch é o SEGUNDO lugar que precisa
 * conhecer um provedor novo (o primeiro é `createDefaultRegistry`, em
 * `lib/agent-engine/edge/llm/providers.ts`), e ficou três casos atrás dele.
 * `tests/unit/provedores-x-registry.test.ts` chama esta função para cada id de
 * `IDS_DE_PROVEDOR` — sem export, a única guarda possível seria procurar
 * `case "..."` no texto do arquivo, que passa com um switch que compila e não
 * executa.
 */
/**
 * A chave de plataforma do provedor — as mesmas variáveis que
 * `llmEdgeConfigFromEnv` lê no turno de produção. Google não tem: o runtime
 * real também não tem ramo de fallback para ele, e prometer aqui um caminho que
 * lá não existe faria o ensaio passar e a mensagem real falhar.
 */
export function chaveDePlataforma(provider: string): string | null {
  const nome = { anthropic: "ANTHROPIC_API_KEY", openai: "OPENAI_API_KEY", openrouter: "OPENROUTER_API_KEY" }[
    provider
  ];
  if (!nome) return null;
  const v = (process.env[nome] ?? "").trim();
  return v === "" ? null : v;
}

export function buildModel(
  provider: string,
  apiKey: string,
  modelId: string,
  baseUrl?: string | null,
): LanguageModel {
  // O PAR ANTES DE INSTANCIAR (issue #2377): o ensaio ("Teste" na aba do
  // agente), o runtime do run e o onboarding passam todos por aqui, e este
  // switch era o único que não conferia nada. Um `agent_versions` gravado com
  // `{provider: 'openai', model: 'claude-sonnet-5'}` chegava ao
  // `createOpenAI(...)(claude-sonnet-5)` e só o 400 do provedor dizia o que
  // acontecia — depois de a tela ter prometido que o ensaio rodava. A recusa
  // é anterior à instância, com provedor, modelo e motivo na mensagem.
  const par = validarParProvedorModelo(provider, modelId);
  if (!par.valido) throw new ParProvedorModeloInvalidoError(provider, modelId, par.motivo);
  switch (provider) {
    case "anthropic":
      return createAnthropic({ apiKey })(modelId);
    case "openai":
      return createOpenAI({ apiKey })(modelId);
    // A ASSINATURA (#1639): mesma fábrica da OpenAI, API pública de Responses. O
    // `apiKey` que chega por aqui é o `access_token` do login por PKCE — quem
    // o monta é o leitor próprio (`lerLoginCodexRenovandoSeProxima`), nunca a
    // tela de chave. Sem este caso o ensaio responderia `unsupported_provider`
    // enquanto o worker atenderia a mensagem real.
    // A lista da conta vem de GET /v1/models, conforme o contrato oficial
    // Sign in with ChatGPT; a inferência usa a API pública de Responses abaixo.
    case PROVEDOR_POR_ASSINATURA:
      return createOpenAI({ apiKey, baseURL: OPENAI_CODEX_ENDPOINT })(modelId);
    case "google":
      return createGoogleGenerativeAI({ apiKey })(modelId);
    case PROVEDOR_GEMINI_ASSINATURA:
      // A conta Google: `apiKey` é o par de tokenos resolvido por
      // `login-gemini.ts`; o transporte descobre o projeto na primeira chamada.
      return createGoogleGenerativeAI({
        apiKey,
        fetch: criarFetchDoCodeAssist({ token: apiKey }),
      })(modelId);
    // O ensaio precisa alcançar o mesmo provedor que o turno real alcança.
    // Sem este caso, o dono que instalou pela opção [1] do instalador publica
    // o agente, clica em "Teste" para conferir antes de confiar, e recebe
    // `unsupported_provider` — enquanto a mensagem de verdade seria respondida
    // normalmente pelo worker. Erro no ensaio lê-se como produto quebrado.
    case "openrouter":
      return createOpenAI({
        apiKey,
        baseURL: OPENROUTER_ENDPOINT,
        headers: cabecalhosDeAtribuicaoOpenRouter(),
      }).chat(modelId); // chat/completions: a OpenRouter não serve /responses para todo modelo (#1130)
    // Mesma fábrica OpenAI-compatível que o registry de produção usa. Sem este
    // caso, o dono que publicou em DeepSeek receberia `unsupported_provider` no
    // ensaio enquanto o worker responderia a mensagem real — ensaio mais
    // rígido que a produção mente sobre o que está quebrado.
    case "deepseek":
      return createOpenAI({ apiKey, baseURL: DEEPSEEK_ENDPOINT })(modelId);
    // Requesty: roteador OpenAI-compatível, pelo mesmo `.chat()` do registry.
    case "requesty":
      return createOpenAI({ apiKey, baseURL: REQUESTY_ENDPOINT }).chat(modelId);
    // AI/ML API: o mesmo transporte contido do registry (chave só para `api.aimlapi.com`).
    case "aimlapi":
      return createOpenAI({
        apiKey,
        baseURL: AIMLAPI_ENDPOINT,
        fetch: fetchDoProvedor(AIMLAPI_ENDPOINT),
      }).chat(modelId);
    // Provedor personalizado (#1642): o endereço vem da credencial, junto da
    // chave. SEM endereço a chamada é RECUSADA — ensaio que fosse para a
    // OpenAI com a chave de um gateway privado diria que o produto não
    // funciona enquanto a produção funcionaria (pelo caminho errado).
    case "custom":
      if (!baseUrl) {
        throw new Error(
          "custom_provider_sem_base_url: cadastre o endereço (base URL) na credencial do provedor personalizado",
        );
      }
      // Endereço escolhido pela empresa: mesma régua de destino do turno do
      // agente (`providers.ts`), senão o ensaio seria a porta para a rede interna.
      // Accept: application/json — ver o provedor `custom` de `providers.ts`.
      return createOpenAI({
        apiKey,
        baseURL: baseUrl,
        fetch: fetchParaDestinoDaOrganizacao(),
        headers: { Accept: "application/json" },
      }).chat(modelId);
    default:
      throw new Error(`unsupported_provider: ${provider}`);
  }
}

function totalUsage(steps: ReadonlyArray<{ usage?: { inputTokens?: number; outputTokens?: number } }>) {
  let inputTokens = 0;
  let outputTokens = 0;
  for (const s of steps) {
    inputTokens += s.usage?.inputTokens ?? 0;
    outputTokens += s.usage?.outputTokens ?? 0;
  }
  return { inputTokens, outputTokens };
}

/**
 * O uso de cada passo, na forma que `computeCostCents` lê para aplicar o degrau
 * do Haiku 5.5 POR REQUISIÇÃO (#5239). O total do turno não é a régua: um turno
 * de vários passos curtos somaria mais de 100 mil e sairia a 5× indevidamente.
 */
function passosParaCusto(
  steps: ReadonlyArray<{ usage?: { inputTokens?: number; outputTokens?: number } }>,
) {
  return steps.map((s) => ({
    inputTokens: s.usage?.inputTokens,
    outputTokens: s.usage?.outputTokens,
  }));
}

export async function runAgent(input: RunAgentInput): Promise<RunAgentResult> {
  const admin = createAdminClient();
  const startedAt = Date.now();

  // 1) Load run row.
  const { data: runRaw } = await admin
    .from("ai_agent_runs")
    .select(
      "id, organization_id, agent_id, agent_version_id, conversation_id, contact_id, channel_session_id, inbound_message_id, status, is_dry_run",
    )
    .eq("id", input.runId)
    .maybeSingle();

  const run = runRaw as RunRow | null;
  if (!run) {
    return { run_id: input.runId, status: "failed", error_code: "run_not_found" };
  }

  // Idempotency: terminal states early-return; running is treated as in-flight elsewhere.
  if (
    run.status === "completed" ||
    run.status === "failed" ||
    run.status === "aborted" ||
    run.status === "handoff"
  ) {
    return { run_id: run.id, status: "skipped" };
  }

  // 2) Promote to running. For non-dry-run rows, the partial unique index
  // (status='running' AND is_dry_run=false) protects from double-execution.
  const { error: promoteErr } = await admin
    .from("ai_agent_runs")
    .update({ status: "running" })
    .eq("id", run.id)
    .eq("organization_id", run.organization_id);
  if (promoteErr) {
    if (promoteErr.code === "23505") {
      // Conversation already has a running run.
      return { run_id: run.id, status: "skipped", abort_reason: "conv_busy" };
    }
    return failFast(run, "internal_error", `promote_failed: ${promoteErr.message}`, startedAt);
  }

  void audit({
    action: "ai_agent.run_started",
    organizationId: run.organization_id,
    resourceType: "ai_agent_run",
    resourceId: run.id,
    metadata: { agent_id: run.agent_id, agent_version_id: run.agent_version_id, is_dry_run: run.is_dry_run },
  });
  await admin.rpc("emit_event" as never, {
    p_event_type: "ai_agent.run_started",
    p_entity_kind: "ai_agent_run",
    p_entity_id: run.id,
    p_payload: { run_id: run.id, agent_id: run.agent_id, is_dry_run: run.is_dry_run },
    p_metadata: { source: "agent-runtime" },
    p_organization_id: run.organization_id,
  } as never);

  let ephemeralTokenId: string | null = null;

  try {
    // 3) Load version.
    const { data: versionRaw } = await admin
      .from("ai_agent_versions")
      .select(
        // `pipeline_ids` e `knowledge_source_ids` ENTRAM no SELECT.
        //
        // A linha 445 lia `version.pipeline_ids` de um objeto que este SELECT
        // nunca trouxe: o `?? []` do call site absorvia o `undefined` e o escopo
        // ficava SEMPRE vazio neste runtime — a marcação da tela existia e não
        // valia aqui. Coluna lida que o SELECT não pede é o defeito que
        // `agent-version-columns-drift.test.ts` existe para pegar nas cópias
        // vigiadas; esta não é uma delas.
        "id, organization_id, agent_id, system_prompt, provider, model, credential_id, tool_ids, channel_session_id, max_steps, token_budget, cost_budget_cents, history_message_window, history_token_window, handoff_keywords, handoff_tool_enabled, created_by, pipeline_ids, knowledge_source_ids",
      )
      .eq("id", run.agent_version_id)
      .eq("organization_id", run.organization_id)
      .maybeSingle();
    const version = versionRaw as VersionRow | null;
    if (!version) {
      return await failRun(run, "version_not_found", "agent version missing", startedAt);
    }

    const { data: agentRaw } = await admin
      .from("ai_agents")
      .select("id, organization_id, created_by, config")
      .eq("id", run.agent_id)
      .eq("organization_id", run.organization_id)
      .maybeSingle();
    const agent = agentRaw as AgentRow | null;

    // 4) Load credential. Plaintext lives only in this scope.
    //
    // Duas origens, na MESMA ordem que `resolveOrgLlmConfig` aplica no turno de
    // produção: a credencial cadastrada pela tela vence, e na falta dela vale a
    // chave de plataforma que veio na instalação.
    //
    // Sem o segundo caminho, o ensaio recusava com "version has no credential"
    // justamente na instalação mais comum — a que rodou o `install.sh`, colou a
    // chave no `.env` e nunca abriu a tela de Credenciais. O agente atendia um
    // cliente de verdade normalmente, e o botão de testar dizia que não dava.
    // Ensaio mais rígido que a produção não é cautela: é dizer que está
    // quebrado o que está funcionando.
    let credentialApiKey: string;
    /** O endereço do provedor personalizado (#1642) — nasce junto da credencial. */
    let credentialBaseUrl: string | null = null;
    /**
     * Quem RESPONDE este turno. É o provider da versão, exceto quando a
     * assinatura não tem login utilizável e a reserva assume: aí a chave é a
     * `openai` da empresa, e montar o modelo com o provider da versão mandaria
     * essa chave de API ao endpoint do Codex — que não a aceita. Chave e
     * provider andam juntos, como no `resolveOrgLlmConfig` do motor.
     */
    let providerDoTurno: string = version.provider;
    /**
     * A RESERVA DA ASSINATURA (#1639), na MESMA escada que o resolvedor do
     * turno usa: a chave `openai` mais recente, ativa e validada da EMPRESA,
     * e na falta dela a chave de plataforma da instalação. Sem nenhuma, `null`
     * — e quem chama responde com o `failRun` de sempre.
     */
    const reservaDaAssinatura = async () => {
      try {
        const { data } = await createAdminClient()
          .from("ai_provider_credentials")
          .select("id")
          .eq("organization_id", run.organization_id)
          .eq("provider", PROVEDOR_DE_RESERVA_DA_ASSINATURA)
          .eq("is_active", true)
          .not("validated_at", "is", null)
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle();
        if (data?.id) {
          const credential = await loadCredential(data.id, run.organization_id);
          return { apiKey: credential.apiKey };
        }
      } catch {
        // Sem linha utilizável (ou `loadCredential` recusou): a escada cai no
        // `.env`, exatamente como o turno de produção cai.
      }
      const daInstalacao = chaveDePlataforma(PROVEDOR_DE_RESERVA_DA_ASSINATURA);
      return { apiKey: daInstalacao };
    }

    if (version.provider === PROVEDOR_POR_ASSINATURA) {
      // A ASSINATURA NÃO É CHAVE: o par de tokens mora na linha de login da
      // empresa e é lido pelo leitor próprio, que ainda renova antes de
      // devolver (janela de 8 dias, `userId: null`). `loadCredential` recusa
      // este provider de propósito — mandaria o JSON dos tokens como chave.
      //
      // Sem linha utilizável → a RESERVA, e sem ela o `failRun` de sempre:
      // nenhum erro novo, só o caminho que já existia.
      const tokens = await lerLoginCodexRenovandoSeProxima({
        admin: createAdminClient(),
        orgId: run.organization_id,
      });
      if (tokens) {
        credentialApiKey = tokens.access_token;
      } else {
        const reserva = await reservaDaAssinatura();
        if (!reserva.apiKey) {
          return await failRun(
            run,
            "credential_invalid",
            `sem linha de login nem chave de reserva para ${version.provider}: conecte a assinatura do ChatGPT em IA › Credenciais`,
            startedAt,
          );
        }
        credentialApiKey = reserva.apiKey;
        providerDoTurno = PROVEDOR_DE_RESERVA_DA_ASSINATURA;
      }
    } else if (version.provider === PROVEDOR_GEMINI_ASSINATURA) {
      // A CONTA GOOGLE: mesma lei do ChatGPT — a linha guarda par de tokenos e
      // `loadCredential` a recusa. Sem login utilizável não há reserva a usar
      // (a chave do Google é outro provedor, `google`), então o erro diz o que
      // fazer em vez de trocar de fabricante por conta própria.
      const tokens = await lerLoginGeminiRenovandoSeProxima({
        admin: createAdminClient(),
        orgId: run.organization_id,
        userId: null,
      });
      if (!tokens) {
        return await failRun(
          run,
          "credential_invalid",
          `sem conta Google conectada para ${version.provider}: conecte em IA › Credenciais (a assinatura AI Pro do aplicativo não rende cota de API)`,
          startedAt,
        );
      }
      credentialApiKey = tokens.access_token;
    } else if (version.credential_id) {
      try {
        const credential = await loadCredential(version.credential_id, run.organization_id);
        credentialApiKey = credential.apiKey;
        credentialBaseUrl = credential.baseUrl;
      } catch (err) {
        const reason = err instanceof CredentialUnavailableError ? err.reason : "decrypt_failed";
        return await failRun(run, `credential_${reason}`, "credential unavailable", startedAt);
      }
    } else {
      const daInstalacao = chaveDePlataforma(version.provider);
      if (!daInstalacao) {
        return await failRun(
          run,
          "credential_invalid",
          `sem chave para ${version.provider}: cadastre em IA › Credenciais ou configure a chave desta instalação`,
          startedAt,
        );
      }
      credentialApiKey = daInstalacao;
    }

    // 5) Resolve inbound text + dispatch context.
    let inboundBody: string | null = null;
    let chatId: string | null = null;
    let waSessionName: string | null = null;
    const conversationIdForHandoff: string | null = run.conversation_id;

    if (run.is_dry_run) {
      inboundBody = input.override?.sampleMessage?.trim() ?? null;
      chatId = input.override?.sampleContact?.phone ?? null;
    } else if (run.inbound_message_id) {
      const { data: msg } = await admin
        .from("messages")
        .select("body")
        .eq("id", run.inbound_message_id)
        .eq("organization_id", run.organization_id)
        .maybeSingle();
      inboundBody = (msg?.body as string | null) ?? null;
    }

    // For non-dry-run, prefetch session_name + contact phone (chatId).
    if (!run.is_dry_run && run.conversation_id) {
      const { data: convRaw } = await admin
        .from("conversations")
        .select(
          `id, contact_id, group_chat_id, is_group, contacts:contact_id(phone_number, wa_identity, wa_lid), channel_sessions:channel_session_id(${CHANNEL_SESSION_REF_COLUMNS})`,
        )
        .eq("id", run.conversation_id)
        .eq("organization_id", run.organization_id)
        .maybeSingle();
      const conv = convRaw as unknown as {
        id: string;
        contact_id: string | null;
        group_chat_id: string | null;
        is_group: boolean;
        contacts: { phone_number: string | null; wa_identity: string | null; wa_lid: string | null } | null;
        channel_sessions: ChannelSessionRef | null;
      } | null;
      if (conv) {
        // Mesmo seam do handler de envio: quem sabe de que coluna sai o ref da
        // sessão, e como o telefone vira endereço, é `lib/channels/`.
        waSessionName = conv.channel_sessions ? resolveSessionRef(conv.channel_sessions) : null;
        // Ficha com telefone extra: a resposta volta pelo número que a pessoa
        // escreveu. A porta de canal decide quem tem isso.
        const ultimoRecebidoChatId = await enderecoDaUltimaRecebida(admin, {
          provider: conv.channel_sessions?.provider,
          isGroup: conv.is_group,
          organizationId: run.organization_id,
          conversationId: conv.id,
          contactId: conv.contact_id,
        });
        chatId = getAdapter(conv.channel_sessions?.provider ?? DEFAULT_CHANNEL_PROVIDER).resolveRecipient({
          isGroup: conv.is_group,
          groupChatId: conv.group_chat_id,
          phoneNumber: conv.contacts?.phone_number,
          waIdentity: conv.contacts?.wa_identity,
          waLid: conv.contacts?.wa_lid,
          ultimoRecebidoChatId,
        });
      }

      // GATE DE ELEGIBILIDADE — este runtime legado (@deprecated, hoje só o
      // dispatcher aposentado o alcança com envio real) TAMBÉM não pode
      // responder uma conversa que uma origem elegível não autorizou. Mesma
      // regra pura do drain/turno. Fail-closed: erro de leitura → falha o run
      // antes de qualquer custo de LLM.
      try {
        const elegib = await decidirElegibilidadeDaConversaViaSupabase(admin, {
          organizationId: run.organization_id,
          conversationId: run.conversation_id,
          agora: new Date(),
          ttlMs: ttlDaAutorizacaoMs(process.env),
        });
        if (elegib !== null && !elegib.permite) {
          return await failRun(run, "nao_elegivel_para_ia", `elegibilidade: ${elegib.motivo}`, startedAt);
        }
      } catch (err) {
        return await failRun(
          run,
          "nao_elegivel_para_ia",
          `elegibilidade indeterminada: ${err instanceof Error ? err.message.slice(0, 120) : "erro"}`,
          startedAt,
        );
      }
    }

    if (!inboundBody) {
      return await failRun(run, "inbound_missing", "no inbound body to process", startedAt);
    }

    // 6) Sentinel keyword check (BEFORE LLM cost).
    const sentinel = buildSentinelRegex(version.handoff_keywords ?? []);
    if (sentinel && sentinel.test(inboundBody)) {
      await finalizeHandoff({
        runId: run.id,
        organizationId: run.organization_id,
        conversationId: conversationIdForHandoff,
        reason: "requested_human",
        source: "sentinel",
        latencyMs: Date.now() - startedAt,
        isDryRun: run.is_dry_run,
      });
      return {
        run_id: run.id,
        status: "handoff",
        abort_reason: "sentinel:requested_human",
        latency_ms: Date.now() - startedAt,
        tokens_in: 0,
        tokens_out: 0,
        cost_cents: 0,
        steps_count: 0,
        would_send_to: { session: waSessionName, chat_id: chatId },
      };
    }

    // O contato do turno sai da CONVERSA quando a linha do run não o traz: o
    // dispatcher antigo gravava o contato da mensagem, que pode vir vazio com a
    // conversa tendo dono. As ferramentas restringem a leitura por ele
    // (`contatoDoTurno`); um turno de conversa sem ele lê como integrador.
    // Sem contato nenhum, o turno não roda — a mesma recusa do motor
    // (`turn_without_contact` em `runAgentTurn`).
    let contatoDoTurno = run.contact_id;
    if (!contatoDoTurno && run.conversation_id) {
      const { data: dono } = await admin
        .from("conversations")
        .select("contact_id")
        .eq("id", run.conversation_id)
        .eq("organization_id", run.organization_id)
        .maybeSingle();
      contatoDoTurno = (dono?.contact_id as string | null | undefined) ?? null;
      if (!contatoDoTurno) {
        return await failRun(run, "turn_without_contact", "conversation has no contact", startedAt);
      }
    }

    // 7) Mint ephemeral token + build MCP context.
    const ephemeral = await mintEphemeralToken({
      organizationId: run.organization_id,
      runId: run.id,
      versionCreatedBy: version.created_by,
      agentCreatedBy: agent?.created_by,
    });
    ephemeralTokenId = ephemeral.id;

    const auth: McpAuthResult = {
      organizationId: run.organization_id,
      role: "ai_operator",
      actor: {
        type: "ai_agent",
        // `id` é o RUN — é o que correlaciona a chamada de tool com o turno no
        // audit. `agent_id` é a linha em `ai_agents`, e é a única que pode ir
        // para `crm_lead_activities.actor_agent_id` (FK). Enquanto só existia
        // `id`, toda tool de escrita chamada por este runtime perdia a atividade
        // na FK: o lead mudava e a timeline não registrava. Ver `Actor` em
        // lib/api/handlers/types.ts.
        id: run.id,
        agent_id: run.agent_id,
        role: "ai_operator",
        api_token_id: ephemeral.id,
      },
      apiTokenId: ephemeral.id,
      scopes: [
        "mcp:read",
        "mcp:write",
        "actor:ai_agent",
        `agent_run:${run.id}`,
        "role:ai_operator",
      ],
    };
    const ctx: McpContext = {
      organizationId: run.organization_id,
      role: "ai_operator",
      actor: auth.actor,
      apiTokenId: ephemeral.id,
      requestId: run.id,
      supabase: admin,
    };
    const handoffSignal: RuntimeHandoffSignal = { triggered: false };
    // #2147 — servidor MCP externo que o dono da instalação registrou. `null`
    // SEM REDE quando a versão não escolheu nenhuma remota (item 7) ou o TURNO
    // TEM CONTATO sem a opção `mcp_externo_no_atendimento` do agente (item 8,
    // escolha (b)). Ligada, o servidor recebe a identidade do contato em
    // cabeçalho (ver `carregar.ts`). `null` também sem registro ou com o
    // servidor calado.
    const servidorExterno = await carregarServidorMcpExternoDoTurno(
      admin,
      run.organization_id,
      version.tool_ids ?? [],
      {
        ...(contatoDoTurno
          ? {
              contatoDoTurno,
              ...(agent?.config?.mcp_externo_no_atendimento === true
                ? {
                    noAtendimento: true,
                    ...(run.conversation_id ? { conversaDoTurno: run.conversation_id } : {}),
                  }
                : {}),
            }
          : {}),
      },
    );
    // Servidores MCP DO AGENTE (migration 9095). `[]` sem rede quando a versão
    // não escolheu ferramenta de nenhum deles. OAuth por contato só carrega
    // com contato do turno; os de chave seguem a mesma opção do agente acima.
    const servidoresDoAgente = await carregarServidoresDoAgenteNoTurno(
      admin,
      run.organization_id,
      run.agent_id,
      version.tool_ids ?? [],
      {
        ...(contatoDoTurno ? { contatoDoTurno } : {}),
        ...(run.conversation_id ? { conversaDoTurno: run.conversation_id } : {}),
        ...(agent?.config?.mcp_externo_no_atendimento === true ? { noAtendimento: true } : {}),
      },
    );
    const tools = pickToolsFromMcp({
      supabase: admin,
      ctx,
      auth,
      toolIds: version.tool_ids ?? [],
      handoffToolEnabled: version.handoff_tool_enabled,
      proposalAiDraftEnabled: (version as { proposal_ai_draft_enabled?: boolean }).proposal_ai_draft_enabled ?? true,
      // `?? []` — o clone sem a coluna 0125 nasce FECHADO.
      pipelineIds: (version as { pipeline_ids?: string[] }).pipeline_ids ?? [],
      modulosLigados: await modulosLigados(admin),
      capacidadesLigadas: await capacidadesDaOrganizacao(admin, run.organization_id),
      handoffSignal,
      ...(servidorExterno ? { servidorMcpExterno: servidorExterno } : {}),
      ...(servidoresDoAgente.length > 0 ? { servidoresDoAgente } : {}),
      ...(contatoDoTurno ? { contatoDoTurno } : {}),
    });

    // 8) Load history with budget.
    const history = run.conversation_id
      ? await loadHistoryWithBudget(admin, {
          conversationId: run.conversation_id,
          organizationId: run.organization_id,
          messageWindow: version.history_message_window,
          tokenWindow: version.history_token_window,
          excludeMessageId: run.inbound_message_id ?? undefined,
        })
      : [];

    // 9) Build LM directly against the provider (BYOK credential — see buildModel doc).
    const model = buildModel(providerDoTurno, credentialApiKey, version.model, credentialBaseUrl);

    // 10) Cost/token guard. Fires BEFORE the next step is taken.
    let abortReason: string | null = null;
    const budgetGuard: StopCondition<ToolSet> = async ({ steps }) => {
      if (handoffSignal.triggered) {
        abortReason = "handoff_tool";
        return true;
      }
      const usage = totalUsage(steps as Array<{ usage?: { inputTokens?: number; outputTokens?: number } }>);
      const totalTokens = usage.inputTokens + usage.outputTokens;
      if (totalTokens > version.token_budget) {
        abortReason = "token_budget_exceeded";
        return true;
      }
      const cost = await computeCostCents({
        provider: providerDoTurno,
        model: version.model,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        steps: passosParaCusto(
          steps as Array<{ usage?: { inputTokens?: number; outputTokens?: number } }>,
        ),
      });
      // Preço desconhecido (`null`) não estoura o limite por chamada: sem
      // número não se compara contra o teto — e também não é contado como 0
      // (grátis), o custo segue `null` para quem reporta. Semântica do seam
      // `pricing.ts`: coalesce(null, 0) no somatório.
      if (cost !== null && cost > version.cost_budget_cents) {
        abortReason = "cost_budget_exceeded";
        return true;
      }
      return false;
    };

    // 11) Run the loop.
    const messages = [
      ...history.map((m) => ({ role: m.role, content: m.content })),
      { role: "user" as const, content: inboundBody },
    ];

    const result =
      providerDoTurno === PROVEDOR_POR_ASSINATURA
        ? await (async () => {
            const streamed = streamText({
              model,
              system: version.system_prompt,
              messages,
              tools,
              stopWhen: [stepCountIs(version.max_steps), budgetGuard],
              providerOptions: { openai: { store: false } },
            });
            const [text, steps, usage, finishReason] = await Promise.all([
              streamed.text,
              streamed.steps,
              streamed.usage,
              streamed.finishReason,
            ]);
            return { text, steps, usage, finishReason };
          })()
        : await generateText({
            model,
            system: version.system_prompt,
            messages,
            tools,
            stopWhen: [stepCountIs(version.max_steps), budgetGuard],
          });

    // 12) Aggregate metrics.
    const usage = totalUsage(result.steps as Array<{ usage?: { inputTokens?: number; outputTokens?: number } }>);
    const cost = await computeCostCents({
      provider: providerDoTurno,
      model: version.model,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      steps: passosParaCusto(
        result.steps as Array<{ usage?: { inputTokens?: number; outputTokens?: number } }>,
      ),
    });
    const latencyMs = Date.now() - startedAt;
    const trace = serializeSteps(result.steps as never);

    // 13) Handoff via tool call?
    if (handoffSignal.triggered) {
      await finalizeHandoff({
        runId: run.id,
        organizationId: run.organization_id,
        conversationId: conversationIdForHandoff,
        reason: (handoffSignal.reason as never) ?? "requested_human",
        source: "tool",
        latencyMs,
        tokensIn: usage.inputTokens,
        tokensOut: usage.outputTokens,
        costCents: cost,
        stepsCount: result.steps.length,
        toolCalls: trace,
        isDryRun: run.is_dry_run,
      });
      return {
        run_id: run.id,
        status: "handoff",
        abort_reason: `tool:${handoffSignal.reason ?? "requested_human"}`,
        tokens_in: usage.inputTokens,
        tokens_out: usage.outputTokens,
        cost_cents: cost,
        latency_ms: latencyMs,
        steps_count: result.steps.length,
        tool_calls: trace,
        would_send_to: { session: waSessionName, chat_id: chatId },
      };
    }

    // 14) Budget abort detected via stopWhen?
    if (abortReason) {
      await finalizeRun({
        runId: run.id,
        organizationId: run.organization_id,
        status: "aborted",
        tokensIn: usage.inputTokens,
        tokensOut: usage.outputTokens,
        costCents: cost,
        latencyMs,
        stepsCount: result.steps.length,
        toolCalls: trace,
        abortReason,
        isDryRun: run.is_dry_run,
      });
      return {
        run_id: run.id,
        status: "aborted",
        abort_reason: abortReason,
        tokens_in: usage.inputTokens,
        tokens_out: usage.outputTokens,
        cost_cents: cost,
        latency_ms: latencyMs,
        steps_count: result.steps.length,
        tool_calls: trace,
        would_send_to: { session: waSessionName, chat_id: chatId },
      };
    }

    // 15) Hit max steps without natural finish?
    if (result.steps.length >= version.max_steps && result.finishReason !== "stop") {
      await finalizeRun({
        runId: run.id,
        organizationId: run.organization_id,
        status: "aborted",
        tokensIn: usage.inputTokens,
        tokensOut: usage.outputTokens,
        costCents: cost,
        latencyMs,
        stepsCount: result.steps.length,
        toolCalls: trace,
        abortReason: "max_steps_reached",
        isDryRun: run.is_dry_run,
      });
      return {
        run_id: run.id,
        status: "aborted",
        abort_reason: "max_steps_reached",
        tokens_in: usage.inputTokens,
        tokens_out: usage.outputTokens,
        cost_cents: cost,
        latency_ms: latencyMs,
        steps_count: result.steps.length,
        tool_calls: trace,
        would_send_to: { session: waSessionName, chat_id: chatId },
      };
    }

    // 16) Happy path. Send the reply through the channel when not dry-run.
    let outboundMessageId: string | null = null;
    const finalText = (result.text ?? "").trim();
    if (!run.is_dry_run && finalText && run.conversation_id) {
      outboundMessageId = await sendFinalResponse({
        supabase: admin,
        organizationId: run.organization_id,
        runId: run.id,
        agentId: run.agent_id,
        conversationId: run.conversation_id,
        text: finalText,
        requestId: run.id,
      });
    }

    await finalizeRun({
      runId: run.id,
      organizationId: run.organization_id,
      status: "completed",
      tokensIn: usage.inputTokens,
      tokensOut: usage.outputTokens,
      costCents: cost,
      latencyMs,
      stepsCount: result.steps.length,
      toolCalls: trace,
      outboundMessageId,
      isDryRun: run.is_dry_run,
    });

    return {
      run_id: run.id,
      status: "completed",
      final_text: finalText,
      tokens_in: usage.inputTokens,
      tokens_out: usage.outputTokens,
      cost_cents: cost,
      latency_ms: latencyMs,
      steps_count: result.steps.length,
      tool_calls: trace,
      would_send_to: { session: waSessionName, chat_id: chatId },
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return await failRun(run, "runtime_error", message, startedAt);
  } finally {
    if (ephemeralTokenId) {
      await revokeEphemeralToken(ephemeralTokenId, run.organization_id).catch(() => {
        // Token TTL=300s; lingering revoke failure is non-critical.
      });
    }
  }
}

async function failRun(
  run: RunRow,
  code: string,
  message: string,
  startedAt: number,
): Promise<RunAgentResult> {
  const latencyMs = Date.now() - startedAt;
  await finalizeRun({
    runId: run.id,
    organizationId: run.organization_id,
    status: "failed",
    errorCode: code,
    errorMessage: message,
    latencyMs,
    isDryRun: run.is_dry_run,
  });
  return {
    run_id: run.id,
    status: "failed",
    error_code: code,
    error_message: message,
    latency_ms: latencyMs,
  };
}

function failFast(
  run: RunRow,
  code: string,
  message: string,
  startedAt: number,
): RunAgentResult {
  // Used when we couldn't even promote to running — no row mutation here.
  return {
    run_id: run.id,
    status: "failed",
    error_code: code,
    error_message: message,
    latency_ms: Date.now() - startedAt,
  };
}
