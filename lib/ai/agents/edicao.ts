/**
 * EDITAR UM AGENTE DE IA — as três escritas que a tela do agente faz, num lugar
 * só: salvar rascunho, publicar e reverter para uma versão anterior.
 *
 * Moravam inline nas server actions de `app/app/ai/agents/[id]/_actions.ts`. O
 * MCP do CRM passou a oferecer as mesmas operações (dono corrigindo o prompt
 * pelo ChatGPT), e duas cópias da orquestração seriam duas réguas: a da tela e
 * a do MCP. Aqui fica a regra; a action e a ferramenta só traduzem quem chama.
 *
 * O que NÃO mudou ao extrair (é a mesma sequência, linha a linha):
 *   - rascunho: `versionCreateSchema` → agente da organização e não arquivado →
 *     `validarEscopoDaVersao` → o rascunho VIGENTE pela régua da tela
 *     (`escolherVersoesDaTela`, com o ponteiro `published_version_id`) → PATCH
 *     nele com `versionPatchSchema`, ou INSERT v(max+1) com nova tentativa em
 *     23505 → auditoria `ai_agent.version_updated` / `ai_agent.version_created`;
 *   - publicar: ids de ferramenta aceitos pelo catálogo → `publishAgentVersion`
 *     (`fn_publish_ai_agent_version`, a única que troca o ponteiro) →
 *     `event_log` + `ai_agent.published`;
 *   - reverter: clona a versão de origem num rascunho novo e o publica; se a
 *     publicação recusa, o rascunho clonado é apagado → `ai_agent.reverted`.
 *
 * O que é novo: quem chama passa o ATOR (pessoa ou token). Pela tela é a
 * pessoa; pelo MCP é o token da conexão, e a auditoria grava
 * `actor_api_token_id` — a mesma forma da rota REST.
 *
 * ⚠️ A organização vem SEMPRE de quem chama (sessão ou token), nunca do pedido.
 * O client é service-role: o filtro por `organization_id` em cada consulta é o
 * que separa os tenants aqui.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import { audit } from "@/lib/audit";
import { logger } from "@/lib/logger";
import { avisaRascunhoPorAplicativo } from "@/lib/ai/agents/aviso-de-rascunho-por-aplicativo";
import { codigoDoEscopo, mensagemDoEscopo, validarEscopoDaVersao } from "@/lib/ai/agents/escopo";
import { impressaoDaVersao } from "@/lib/ai/agents/impressao-da-versao";
import { RASCUNHO_MUDOU } from "@/lib/ai/agents/mesmo-rascunho";
import { publishAgentVersion, type PublishFail } from "@/lib/ai/agents/publish";
import { PUBLISH_ERROR_CODES, versionCreateSchema, versionPatchSchema } from "@/lib/ai/agents/validation";
import { escolherVersoesDaTela } from "@/lib/ai/agents/versoes-da-tela";
import { toolIdAceito } from "@/lib/mcp/servidor-externo/ids";
// Do catálogo estático, e não de `@/lib/mcp/tools`: as ferramentas do MCP que
// editam agentes importam ESTE módulo, e o índice delas importaria a si mesmo.
import { VALID_TOOL_IDS } from "@/lib/mcp/tools/catalog";
import { VERSION_COLUMNS, linhaDoRascunhoClonado, type LinhaDaVersao } from "./linha-da-versao";

export { VERSION_COLUMNS, linhaDoRascunhoClonado, type LinhaDaVersao } from "./linha-da-versao";

/** Quem edita. Pela tela, a pessoa; pelo MCP, o token (e `userId` nulo). */
export interface AtorDaEdicao {
  userId: string | null;
  apiTokenId: string | null;
  requestId: string;
}

/** Edição pontual de um rascunho já identificado e revisado pelo operador. */
export async function salvarInstrucaoRevisada(args: {
  org: string;
  agente: string;
  versao: string;
  revisao: string;
  texto: string;
  ator: AtorDaEdicao;
}) {
  if (!versionPatchSchema.safeParse({ system_prompt: args.texto }).success) return false;
  const versaoId = args.versao;
  // A comparação e a gravação são um único comando. O texto trafega como parâmetro.
  const r = await getRequestPool().query(
    `update ai_agent_versions v set system_prompt = $1
      where v.organization_id = $2 and v.agent_id = $3 and v.id = $4 and v.status = 'draft'
        and v.xmin::text = $5
        and exists (select 1 from ai_agents a where a.organization_id=v.organization_id and a.id=v.agent_id
          and a.archived_at is null and a.published_version_id is distinct from v.id)
        and not exists (select 1 from ai_agent_versions nova where nova.organization_id=v.organization_id
          and nova.agent_id=v.agent_id and nova.version_number > v.version_number
          and (nova.status = 'draft' or exists (
            select 1 from ai_agents a where a.organization_id = nova.organization_id
              and a.id = nova.agent_id and a.published_version_id = nova.id)))`,
    [args.texto, args.org, args.agente, versaoId, args.revisao],
  );
  if (r.rowCount !== 1) return false;
  void audit({
    action: "ai_agent.version_updated",
    actorUserId: args.ator.userId,
    actorApiTokenId: args.ator.apiTokenId,
    organizationId: args.org,
    resourceType: "ai_agent_version",
    resourceId: versaoId,
    requestId: args.ator.requestId,
    metadata: { agent_id: args.agente, fields: ["system_prompt"] },
  });
  return true;
}

export type ResultadoDaEdicao<T> =
  | { ok: true; data: T }
  | { ok: false; error: string; message?: string; details?: unknown };

export interface AgenteDaEdicao {
  id: string;
  kind: string;
  archived_at: string | null;
  name: string | null;
  description: string | null;
  priority: number | null;
  published_version_id: string | null;
}

/** O erro de uma leitura que não respondeu, como o cliente do banco o devolve. */
type ErroDaLeitura = { message?: string; code?: string } | null;

/** O número da próxima versão (o maior + 1). Com `erro`, a leitura não respondeu e o número não vale. */
async function proximoNumero(
  admin: SupabaseClient,
  orgId: string,
  agentId: string,
): Promise<{ numero: number; erro: ErroDaLeitura }> {
  const { data: maxRow, error } = await admin
    .from("ai_agent_versions")
    .select("version_number")
    .eq("agent_id", agentId)
    .eq("organization_id", orgId)
    .order("version_number", { ascending: false })
    .limit(1)
    .maybeSingle();
  return { numero: ((maxRow as { version_number?: number } | null)?.version_number ?? 0) + 1, erro: error };
}

/** O assistente da organização, ou `null` quando ele não existe. Com `erro`, a leitura não respondeu. */
async function lerAgente(
  admin: SupabaseClient,
  orgId: string,
  agentId: string,
): Promise<{ agente: AgenteDaEdicao | null; erro: ErroDaLeitura }> {
  const { data, error } = await admin
    .from("ai_agents")
    .select("id, kind, archived_at, name, description, priority, published_version_id")
    .eq("id", agentId)
    .eq("organization_id", orgId)
    .maybeSingle();
  return { agente: (data as AgenteDaEdicao | null) ?? null, erro: error };
}

/**
 * A edição que não concluiu por motivo interno (a leitura ou a gravação não
 * respondeu). A causa fica no log, com o `request_id` do pedido; quem chamou
 * recebe `internal_error`, sem mensagem.
 */
function edicaoQueNaoConcluiu(
  args: { orgId: string; agentId: string; ator: AtorDaEdicao },
  onde: string,
  causa: { message?: string; code?: string } | null,
): { ok: false; error: "internal_error" } {
  logger.error("[ai_agents/edicao] a edição não concluiu", {
    onde,
    organization_id: args.orgId,
    agent_id: args.agentId,
    request_id: args.ator.requestId,
    error: (causa?.message ?? "sem detalhe").slice(0, 500),
    ...(causa?.code ? { code: causa.code } : {}),
  });
  return { ok: false, error: "internal_error" };
}

// ---------------------------------------------------------------------------
// Salvar rascunho
// ---------------------------------------------------------------------------

export async function salvarRascunhoDaVersao(
  admin: SupabaseClient,
  args: { orgId: string; agentId: string; payload: unknown; ator: AtorDaEdicao },
): Promise<ResultadoDaEdicao<{ version_id: string; version_number: number; criada: boolean; agente: AgenteDaEdicao }>> {
  const { orgId, agentId, payload, ator } = args;

  const parsed = versionCreateSchema.safeParse(payload);
  if (!parsed.success) {
    return { ok: false, error: "validation_failed", details: parsed.error.flatten() };
  }
  const v = parsed.data;

  const { agente, erro: erroDoAgente } = await lerAgente(admin, orgId, agentId);
  // Leitura que não respondeu não é "assistente não encontrado".
  if (erroDoAgente) return edicaoQueNaoConcluiu(args, "salvar_rascunho.ler_agente", erroDoAgente);
  if (!agente) return { ok: false, error: "not_found" };
  if (agente.archived_at) return { ok: false, error: "agent_archived" };

  // O escopo aponta para coisas que EXISTEM nesta organização.
  const escopo = await validarEscopoDaVersao(admin, orgId, {
    provider: v.provider,
    pipeline_ids: v.pipeline_ids,
    knowledge_source_ids: v.knowledge_source_ids,
    skill_names: v.skill_names,
    credential_id: v.credential_id,
    channel_session_id: v.channel_session_id,
  });
  if (!escopo.ok) {
    return { ok: false, error: codigoDoEscopo(escopo), message: mensagemDoEscopo(escopo) };
  }

  // Em QUAL rascunho esta escrita cai — pela MESMA régua que a tela usa para
  // decidir qual versão abrir. Ver o histórico do defeito em `_actions.ts`
  // (rascunho SUPERADO não é regravado; o ponteiro é medida, não palpite).
  const { data: versoes, error: erroDasVersoes } = await admin
    .from("ai_agent_versions")
    .select("id, version_number, status")
    .eq("organization_id", orgId)
    .eq("agent_id", agentId)
    .order("version_number", { ascending: false });
  // Leitura que não respondeu não é "sem rascunho em aberto".
  if (erroDasVersoes) return edicaoQueNaoConcluiu(args, "salvar_rascunho.ler_versoes", erroDasVersoes);
  const { draft: rascunhoVigente, base } = escolherVersoesDaTela(versoes ?? [], agente.published_version_id ?? null);

  if (rascunhoVigente) {
    const patch = versionPatchSchema.safeParse(payload);
    if (!patch.success) {
      return { ok: false, error: "validation_failed", details: patch.error.flatten() };
    }
    const update: Record<string, unknown> = { ...patch.data };
    const { data: atualizada, error } = await admin
      .from("ai_agent_versions")
      .update(update)
      .eq("id", rascunhoVigente.id)
      .eq("organization_id", orgId)
      .select(VERSION_COLUMNS)
      .single();
    if (error || !atualizada) {
      return edicaoQueNaoConcluiu(args, "salvar_rascunho.atualizar", error);
    }
    void audit({
      action: "ai_agent.version_updated",
      actorUserId: ator.userId,
      actorApiTokenId: ator.apiTokenId,
      organizationId: orgId,
      resourceType: "ai_agent_version",
      resourceId: rascunhoVigente.id,
      requestId: ator.requestId,
      metadata: { agent_id: agentId, fields: Object.keys(update) },
    });
    // Rascunho salvo por token avisa na Central; pela tela, não (a régua é dele).
    void avisaRascunhoPorAplicativo(admin, { organizationId: orgId, agentId, userId: ator.userId });
    return {
      ok: true,
      data: {
        version_id: rascunhoVigente.id,
        version_number: rascunhoVigente.version_number,
        criada: false,
        agente,
      },
    };
  }

  let reserva: { reserve_provider: string | null; reserve_model: string | null } = {
    reserve_provider: null,
    reserve_model: null,
  };
  if (base) {
    const { data, error } = await admin
      .from("ai_agent_versions")
      .select("reserve_provider, reserve_model")
      .eq("id", base.id)
      .eq("organization_id", orgId)
      .eq("agent_id", agentId)
      .maybeSingle();
    if (error || !data) return edicaoQueNaoConcluiu(args, "salvar_rascunho.ler_reserva", error);
    reserva = data;
  }

  // Cria rascunho v(max+1) com nova tentativa em 23505.
  for (let tentativa = 0; tentativa < 3; tentativa++) {
    const { numero, erro: erroDoNumero } = await proximoNumero(admin, orgId, agentId);
    // Leitura que não respondeu não é "nenhuma versão até aqui".
    if (erroDoNumero) return edicaoQueNaoConcluiu(args, "salvar_rascunho.ler_numero", erroDoNumero);
    const { data: criada, error } = await admin
      .from("ai_agent_versions")
      .insert({
        organization_id: orgId,
        agent_id: agentId,
        version_number: numero,
        system_prompt: v.system_prompt,
        provider: v.provider,
        model: v.model,
        credential_id: v.credential_id,
        tool_ids: v.tool_ids,
        trigger_config: v.trigger_config ?? undefined,
        channel_session_id: v.channel_session_id,
        max_steps: v.max_steps,
        token_budget: v.token_budget,
        cost_budget_cents: v.cost_budget_cents,
        history_message_window: v.history_message_window,
        history_token_window: v.history_token_window,
        handoff_keywords: v.handoff_keywords,
        handoff_tool_enabled: v.handoff_tool_enabled,
        handoff_legal_enabled: v.handoff_legal_enabled,
        image_vision_enabled: v.image_vision_enabled,
        proposal_ai_draft_enabled: v.proposal_ai_draft_enabled,
        cases_enabled: v.cases_enabled,
        operator_enabled: v.operator_enabled,
        operator_model: v.operator_model,
        operator_tool_ids: v.operator_tool_ids,
        pipeline_ids: v.pipeline_ids,
        knowledge_source_ids: v.knowledge_source_ids,
        skill_names: v.skill_names,
        split_messages: v.split_messages,
        split_max_chars: v.split_max_chars,
        inbound_debounce_ms: v.inbound_debounce_ms ?? null,
        reply_min_interval_ms: v.reply_min_interval_ms ?? null,
        followup: v.followup,
        voz_enabled: v.voz_enabled,
        voz_quando: v.voz_quando,
        reserve_provider: reserva.reserve_provider,
        reserve_model: reserva.reserve_model,
        status: "draft",
        created_by: ator.userId,
      })
      .select("id, version_number")
      .single();

    if (!error && criada) {
      void audit({
        action: "ai_agent.version_created",
        actorUserId: ator.userId,
        actorApiTokenId: ator.apiTokenId,
        organizationId: orgId,
        resourceType: "ai_agent_version",
        resourceId: criada.id,
        requestId: ator.requestId,
        metadata: { agent_id: agentId, version_number: criada.version_number },
      });
      void avisaRascunhoPorAplicativo(admin, { organizationId: orgId, agentId, userId: ator.userId });
      return {
        ok: true,
        data: { version_id: criada.id, version_number: criada.version_number, criada: true, agente },
      };
    }
    if (error?.code !== "23505") {
      return edicaoQueNaoConcluiu(args, "salvar_rascunho.criar", error);
    }
  }
  return { ok: false, error: "internal_error", message: "Conflito de versionamento." };
}

// ---------------------------------------------------------------------------
// Publicar
// ---------------------------------------------------------------------------

function registrarPublicacao(
  admin: SupabaseClient,
  orgId: string,
  r: { agent_id: string; version_id: string; previous_version_id: string | null; published_at: string },
): void {
  void admin
    .from("event_log")
    .insert({
      organization_id: orgId,
      event_type: "ai_agent.published",
      // `entity_kind` é NOT NULL sem default: sem ele o evento nunca é gravado.
      entity_kind: "ai_agent",
      payload: {
        agent_id: r.agent_id,
        version_id: r.version_id,
        previous_version_id: r.previous_version_id,
        published_at: r.published_at,
      },
    })
    .then(({ error }) => {
      if (error) logger.error("[ai_agents/edicao] event_log error", { error: error.message });
    });
}

function ferramentasInvalidas(toolIds: string[] | null | undefined): string[] {
  const validos = new Set<string>(VALID_TOOL_IDS as readonly string[]);
  return (toolIds ?? []).filter((t) => !toolIdAceito(t, validos));
}

/**
 * A publicação que não entrou. Recusa de regra segue com o código dela. O que
 * não é recusa sai como `internal_error`, e a causa fica no log, com o
 * `request_id` do pedido.
 */
function publicacaoQueNaoEntrou(
  r: PublishFail,
  args: { orgId: string; agentId: string; ator: AtorDaEdicao },
): { ok: false; error: string } {
  if (PUBLISH_ERROR_CODES.has(r.code)) return { ok: false, error: r.code };
  logger.error("[ai_agents/edicao] a publicação não concluiu", {
    organization_id: args.orgId,
    agent_id: args.agentId,
    request_id: args.ator.requestId,
    error: r.message.slice(0, 500),
  });
  return { ok: false, error: "internal_error" };
}

export async function publicarVersao(
  admin: SupabaseClient,
  args: {
    orgId: string;
    agentId: string;
    versionId: string;
    ator: AtorDaEdicao;
    /**
     * A impressão do rascunho que a pessoa VIU na caixa de publicar
     * (`impressaoDaVersao`). Presente: a linha de agora tem de dar a mesma, ou a
     * publicação é recusada com `rascunho_mudou`. Ausente (o MCP do CRM, que
     * não mostra caixa nenhuma): publica como sempre.
     */
    impressaoVista?: string;
  },
): Promise<ResultadoDaEdicao<{ version_id: string; previous_version_id: string | null; published_at: string }>> {
  const { orgId, agentId, versionId, ator, impressaoVista } = args;

  const { data, error: erroDaLeitura } = await admin
    .from("ai_agent_versions")
    .select(VERSION_COLUMNS)
    .eq("id", versionId)
    .eq("organization_id", orgId)
    .maybeSingle();
  // Leitura que não respondeu não é "versão não encontrada".
  if (erroDaLeitura) return edicaoQueNaoConcluiu(args, "publicar.ler_versao", erroDaLeitura);
  const alvo = data as unknown as (LinhaDaVersao & { agent_id: string }) | null;
  if (!alvo || alvo.agent_id !== agentId) {
    return { ok: false, error: "version_not_found" };
  }
  // Publica-se o que foi visto. `ai_agent_versions` não tem `updated_at`, então
  // a conferência é pelo conteúdo: outra aba, outra pessoa ou um aplicativo
  // conectado pode ter regravado o rascunho com a caixa aberta.
  // ponytail: sobra a janela de milissegundos entre esta leitura e a função de
  // publicar. Fechá-la pede a conferência dentro de `fn_publish_ai_agent_version`
  // (migration) — quando alguém medir a corrida acontecendo.
  if (impressaoVista !== undefined && impressaoDaVersao(alvo) !== impressaoVista) {
    return { ok: false, error: RASCUNHO_MUDOU };
  }
  const invalidas = ferramentasInvalidas(alvo.tool_ids);
  if (invalidas.length > 0) {
    return { ok: false, error: "tool_id_invalid", details: { invalid: invalidas } };
  }

  const r = await publishAgentVersion(admin, {
    orgId,
    agentId,
    versionId,
    quemPublicou: { actorUserId: ator.userId, actorApiTokenId: ator.apiTokenId, requestId: ator.requestId },
  });
  if (!r.ok) {
    return publicacaoQueNaoEntrou(r, args);
  }

  registrarPublicacao(admin, orgId, r);
  void audit({
    action: "ai_agent.published",
    actorUserId: ator.userId,
    actorApiTokenId: ator.apiTokenId,
    organizationId: orgId,
    resourceType: "ai_agent",
    resourceId: agentId,
    requestId: ator.requestId,
    metadata: { version_id: r.version_id, previous_version_id: r.previous_version_id },
  });

  return {
    ok: true,
    data: { version_id: r.version_id, previous_version_id: r.previous_version_id, published_at: r.published_at },
  };
}

// ---------------------------------------------------------------------------
// Reverter
// ---------------------------------------------------------------------------

/**
 * Cria uma nova versão idêntica a `versionId` e a publica. Mesma validação de
 * ferramentas e de escopo do publicar. Se a publicação recusa, o rascunho
 * clonado é apagado — reverter não deixa lixo no Histórico.
 */
export async function reverterParaVersao(
  admin: SupabaseClient,
  args: { orgId: string; agentId: string; versionId: string; ator: AtorDaEdicao },
): Promise<
  ResultadoDaEdicao<{ new_version_id: string; new_version_number: number; previous_version_id: string | null }>
> {
  const { orgId, agentId, versionId, ator } = args;

  const { agente, erro: erroDoAgente } = await lerAgente(admin, orgId, agentId);
  // Leitura que não respondeu não é "assistente não encontrado".
  if (erroDoAgente) return edicaoQueNaoConcluiu(args, "reverter.ler_agente", erroDoAgente);
  if (!agente) return { ok: false, error: "not_found" };
  if (agente.archived_at) return { ok: false, error: "agent_archived" };

  const { data: origem, error: erroDaLeitura } = await admin
    .from("ai_agent_versions")
    .select(VERSION_COLUMNS)
    .eq("id", versionId)
    .eq("organization_id", orgId)
    .eq("agent_id", agentId)
    .maybeSingle();
  // Leitura que não respondeu não é "versão não encontrada".
  if (erroDaLeitura) return edicaoQueNaoConcluiu(args, "reverter.ler_versao", erroDaLeitura);
  if (!origem) return { ok: false, error: "version_not_found" };
  const src = origem as unknown as LinhaDaVersao & {
    reserve_provider?: string | null;
    reserve_model?: string | null;
  };

  const invalidas = ferramentasInvalidas(src.tool_ids);
  if (invalidas.length > 0) {
    return { ok: false, error: "tool_id_invalid", details: { invalid: invalidas } };
  }

  const escopo = await validarEscopoDaVersao(admin, orgId, { provider: src.provider });
  if (!escopo.ok) {
    return { ok: false, error: codigoDoEscopo(escopo), message: mensagemDoEscopo(escopo) };
  }

  let criadaId: string | null = null;
  let criadaNumero: number | null = null;
  for (let tentativa = 0; tentativa < 3; tentativa++) {
    const { numero, erro: erroDoNumero } = await proximoNumero(admin, orgId, agentId);
    // Leitura que não respondeu não é "nenhuma versão até aqui".
    if (erroDoNumero) return edicaoQueNaoConcluiu(args, "reverter.ler_numero", erroDoNumero);
    const { data: criada, error } = await admin
      .from("ai_agent_versions")
      .insert({
        organization_id: orgId,
        agent_id: agentId,
        version_number: numero,
        ...linhaDoRascunhoClonado(src),
        reserve_provider: src.reserve_provider ?? null,
        reserve_model: src.reserve_model ?? null,
        status: "draft",
        created_by: ator.userId,
      })
      .select("id, version_number")
      .single();
    if (!error && criada) {
      criadaId = criada.id;
      criadaNumero = criada.version_number;
      break;
    }
    if (error?.code !== "23505") {
      return edicaoQueNaoConcluiu(args, "reverter.criar", error);
    }
  }
  if (!criadaId || criadaNumero == null) {
    return { ok: false, error: "internal_error", message: "Conflito de versionamento." };
  }

  const r = await publishAgentVersion(admin, {
    orgId,
    agentId,
    versionId: criadaId,
    quemPublicou: { actorUserId: ator.userId, actorApiTokenId: ator.apiTokenId, requestId: ator.requestId },
  });
  if (!r.ok) {
    await admin
      .from("ai_agent_versions")
      .delete()
      .eq("id", criadaId)
      .eq("organization_id", orgId)
      .eq("status", "draft");
    return publicacaoQueNaoEntrou(r, args);
  }

  registrarPublicacao(admin, orgId, r);
  void audit({
    action: "ai_agent.reverted",
    actorUserId: ator.userId,
    actorApiTokenId: ator.apiTokenId,
    organizationId: orgId,
    resourceType: "ai_agent",
    resourceId: agentId,
    requestId: ator.requestId,
    metadata: {
      from_version_id: versionId,
      new_version_id: criadaId,
      new_version_number: criadaNumero,
      previous_version_id: r.previous_version_id,
    },
  });

  return {
    ok: true,
    data: { new_version_id: criadaId, new_version_number: criadaNumero, previous_version_id: r.previous_version_id },
  };
}
