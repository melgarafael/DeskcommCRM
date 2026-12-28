/**
 * MCP tools de governança de atendimento (G6-01, spec 13 §6).
 *
 * Superfície para agentes externos (Vendaval):
 *   - crm_assign_conversation — atribui/transfere/libera (reuso de fn_conversation_assign)
 *   - crm_manage_tags         — add/remove tags em conversation|contact|lead (validação G3-05)
 *   - crm_get_queue_status    — snapshot da fila da org (read-only)
 *
 * org SEMPRE do ctx (fonte confiável), NUNCA do input. Escrita → audit dedicado
 * (além do mcp.tool_called que o server core já emite). Cross-org negado: fn
 * guard INB-06a (assign) e filtro organization_id explícito (tags).
 */
import { z } from "zod";

import { observeServiceOrigin } from "@/lib/atendimento/origem";
import {
  definirSetorDaConversa,
  type RecusaDoSetor,
} from "@/lib/atendimento/setor-da-conversa";
import { audit } from "@/lib/audit";
import { logger } from "@/lib/logger";
import { normalizarTags } from "@/lib/contacts/tag-normalizada";
import { conversationTagSchema, conversationTagsSchema } from "@/lib/schemas/messaging";
import { getQueueStatus } from "@/lib/routing/queue";
import { marcaDoAssistido } from "@/lib/automation/parada-no-assistido";
import type { McpContext } from "../types";
import type { McpToolDefinition } from "../types";
import { falhaInterna } from "../falha-interna";

/** Payload de auditoria a partir do ator do ctx (user humano ou ai_agent). */
function actorAudit(ctx: Pick<McpContext, "actor">): {
  actorUserId: string | null;
  metadataActor: Record<string, unknown>;
} {
  const actor = ctx.actor;
  if (actor.type === "user") {
    return { actorUserId: actor.id, metadataActor: { actor_type: "user" } };
  }
  return {
    actorUserId: null,
    metadataActor: { actor_type: actor.type, actor_id: actor.id, ...marcaDoAssistido(actor) },
  };
}

// ---------------------------------------------------------------------------
// crm_assign_conversation
// ---------------------------------------------------------------------------

const assignInputShape = {
  conversation_id: z.string().uuid(),
  /** null = release (volta à fila). */
  to_user_id: z.string().uuid().nullable().default(null),
  reason: z.enum(["transfer", "release"]).default("transfer"),
};

/** Cross-field: release ⇔ to_user_id null; transfer ⇔ to_user_id preenchido. */
const assignObject = z
  .object(assignInputShape)
  .refine((d) => (d.to_user_id === null) === (d.reason === "release"), {
    message: "release exige to_user_id null; transfer exige to_user_id.",
  });

export const crmAssignConversation: McpToolDefinition<typeof assignInputShape> = {
  name: "crm_assign_conversation",
  description:
    "Atribui/transfere uma conversa a um atendente (reason='transfer', to_user_id preenchido) " +
    "ou libera de volta à fila (reason='release', to_user_id null). Grava assignment event " +
    "auditado. Recusa destino de outra org (guard de membership). Idempotente: se a conversa " +
    "já está no estado alvo, retorna sucesso sem duplicar evento. Atribuir não interrompe o seu " +
    "próprio turno: pode ser chamada junto com a passagem para uma pessoa, em qualquer ordem.",
  inputSchema: assignInputShape,
  category: "write",
  requiresRole: "agent",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const parsed = assignObject.parse(input);

    // Defesa em profundidade — service role bypassa RLS: a conversa TEM que ser da org.
    const { data: conv, error: convErr } = await ctx.supabase
      .from("conversations")
      .select("id, organization_id, assigned_to_user_id")
      .eq("id", parsed.conversation_id)
      .eq("organization_id", ctx.organizationId)
      .maybeSingle();
    if (convErr) throw new Error(falhaInterna(ctx, "crm_assign_conversation.conversa", convErr));
    if (!conv) throw new Error("conversation_not_found");

    const currentOwner = conv.assigned_to_user_id ?? null;

    // Idempotência por (conversation_id, to, reason) — REPLAY (comando repetido
    // após o 1º já ter aplicado): a conversa JÁ está no dono alvo ⇒ nada a mudar,
    // retorna sucesso sem novo assignment event.
    if (currentOwner === parsed.to_user_id) {
      return {
        assigned: true,
        conversation_id: parsed.conversation_id,
        assigned_to_user_id: parsed.to_user_id,
        reason: parsed.reason,
        idempotent: true,
      };
    }

    // fn_conversation_assign: UPDATE + assignment event na MESMA transação; RAISE
    // (guard INB-06a) se destino não é membro ativo da org. p_enforce_expected=
    // true com o dono que ACABAMOS de ler ⇒ optimistic lock: sob CORRIDA (dois
    // assigns idênticos leem o mesmo dono antigo), o 1º vence (1 evento) e o 2º
    // vê o dono já mudado (v_from ≠ expected) ⇒ 0 rows, SEM evento duplicado.
    //
    // `p_source_job_id` (#3926): o turno DIZ que foi ele quem atribuiu, e o
    // gatilho de assumir poupa esse job em vez de revogá-lo. Vem de
    // `ctx.sourceJobId` — campo que o runtime injeta e o modelo NÃO escreve —,
    // então é nulo em toda chamada de fora do turno (rota MCP, Inbox, automação)
    // e o comportamento delas não muda. Sem isso, o próprio turno era marcado
    // `failed`/`conversation_command_taken` e a passagem e a mudança de etapa
    // que vinham depois morriam na guarda de fronteira.
    const { data: rows, error: assignErr } = await ctx.supabase.rpc("fn_conversation_assign", {
      p_organization_id: ctx.organizationId,
      p_conversation_id: parsed.conversation_id,
      p_to_user_id: parsed.to_user_id,
      p_reason: parsed.reason,
      p_expected_assignee: currentOwner,
      p_enforce_expected: true,
      p_source_job_id: ctx.sourceJobId ?? null,
    });
    if (assignErr) throw new Error(falhaInterna(ctx, "crm_assign_conversation.atribuir", assignErr));
    if (!Array.isArray(rows) || rows.length === 0) {
      // 0 rows = perdeu o optimistic lock. Re-lê: se o dono já é o alvo, foi a
      // corrida idêntica (sibling aplicou) ⇒ idempotente. Senão, outro assign
      // concorrente venceu com destino diferente ⇒ conflito.
      const { data: recheck } = await ctx.supabase
        .from("conversations")
        .select("assigned_to_user_id")
        .eq("id", parsed.conversation_id)
        .eq("organization_id", ctx.organizationId)
        .maybeSingle();
      if (recheck && (recheck.assigned_to_user_id ?? null) === parsed.to_user_id) {
        return {
          assigned: true,
          conversation_id: parsed.conversation_id,
          assigned_to_user_id: parsed.to_user_id,
          reason: parsed.reason,
          idempotent: true,
        };
      }
      throw new Error("assignment_conflict");
    }

    const a = actorAudit(ctx);
    await audit({
      action: parsed.reason === "release" ? "conversation.released" : "conversation.transferred",
      actorUserId: a.actorUserId,
      actorApiTokenId: ctx.apiTokenId,
      organizationId: ctx.organizationId,
      resourceType: "conversation",
      resourceId: parsed.conversation_id,
      requestId: ctx.requestId,
      metadata: { ...a.metadataActor, to_user_id: parsed.to_user_id, reason: parsed.reason, via: "mcp" },
    });

    return {
      assigned: true,
      conversation_id: parsed.conversation_id,
      assigned_to_user_id: parsed.to_user_id,
      reason: parsed.reason,
      idempotent: false,
    };
  },
};

// ---------------------------------------------------------------------------
// crm_manage_tags
// ---------------------------------------------------------------------------

const TAG_TARGET_TABLE = {
  conversation: "conversations",
  contact: "contacts",
  lead: "crm_leads",
} as const;

const TAG_AUDIT_ACTION = {
  conversation: "conversation.tags_changed",
  contact: "contact.tags_changed",
  lead: "lead.tags_changed",
} as const;

/**
 * O evento "ganhou tag" de cada alvo — o MESMO que a tela emite (PATCH de
 * contato em `app/api/v1/contacts/_handler.ts`, PATCH de negócio em
 * `app/api/v1/leads/_handler.ts`). Sem ele, a regra "Quando um contato ganhar
 * uma tag" disparava quando a pessoa punha a tag na tela e ficava muda quando
 * um sistema de fora (n8n) punha a mesma tag pela MCP — a mesma ação, dois
 * desfechos. Conversa não tem esse gatilho: fica de fora.
 */
const TAG_ADDED_EVENT = {
  contact: { eventType: "contact.tag_added", entityKind: "contact" },
  lead: { eventType: "lead.tag_added", entityKind: "crm_lead" },
} as const;

const tagsInputShape = {
  target_kind: z.enum(["conversation", "contact", "lead"]),
  target_id: z.string().uuid(),
  add: z.array(z.string()).optional(),
  remove: z.array(z.string()).optional(),
};

export const crmManageTags: McpToolDefinition<typeof tagsInputShape> = {
  name: "crm_manage_tags",
  description:
    "Adiciona/remove tags em uma conversation, contact ou lead. Tags são normalizadas " +
    "(lowercase, trim, ≤40 chars cada, ≤20 no total). Informe ao menos um de add/remove. " +
    "Recusa alvo de outra org.",
  inputSchema: tagsInputShape,
  category: "write",
  requiresRole: "agent",
  requiresScope: "mcp:write",
  handler: (input, ctx) => aplicarMarcadores(input, ctx),
};

// A versão vem da revisão assinada, nunca do argumento público da ferramenta.
export async function aplicarMarcadores(
  input: z.infer<z.ZodObject<typeof tagsInputShape>>,
  ctx: Pick<McpContext, "organizationId" | "actor" | "requestId" | "supabase"> & { apiTokenId?: string },
  versaoRevisada?: string,
  eventos?: McpContext["supabase"],
) {
    const addTags = (input.add ?? []).map((t) => conversationTagSchema.parse(t));
    const removeTags = new Set((input.remove ?? []).map((t) => conversationTagSchema.parse(t)));
    if (addTags.length === 0 && removeTags.size === 0) {
      throw new Error("informe ao menos uma tag em add ou remove");
    }

    const table = TAG_TARGET_TABLE[input.target_kind];

    // O contato do negócio entra na origem do atendimento do evento "ganhou tag".
    const colunas: string = input.target_kind === "lead" ? "id, tags, contact_id" : "id, tags";
    const { data, error: fetchErr } = await ctx.supabase
      .from(table)
      .select(colunas)
      .eq("id", input.target_id)
      .eq("organization_id", ctx.organizationId)
      .maybeSingle();
    if (fetchErr) throw new Error(falhaInterna(ctx, "crm_manage_tags.ler", fetchErr));
    if (!data) throw new Error("target_not_found");
    const row = data as unknown as { tags: string[] | null; contact_id?: string | null };

    // O que já está gravado pode vir em caixa mista (dado anterior à #1224):
    // sem normalizar aqui, `remove: ["vip"]` não alcançaria o "VIP" do banco e
    // o marcador ficaria impossível de tirar pela MCP.
    const current = normalizarTags(row.tags ?? []);
    const merged = [...current, ...addTags].filter((t) => !removeTags.has(t));
    // Dedup + teto de 20 (rejeita se estourar) — mesma validação da G3-05.
    const nextTags = conversationTagsSchema.parse(merged);

    // Só as tags que o alvo NÃO tinha: pôr de novo a que já estava não é "ganhar".
    const addedTags = nextTags.filter((t) => !current.includes(t));
    const eventoDeTag = input.target_kind === "conversation" ? null : TAG_ADDED_EVENT[input.target_kind];
    const contatoDoAlvo =
      input.target_kind === "contact"
        ? input.target_id
        : (row.contact_id ?? null);
    // Observada ANTES da escrita, como a tela faz: é o atendimento em que a tag entrou.
    // No MCP, o próprio contexto registra o evento. Na revisão do assistente,
    // a sessão edita o alvo e só a origem e a emissão usam o cliente de eventos.
    let tagServiceOrigin = null;
    if (eventoDeTag && addedTags.length > 0) {
      tagServiceOrigin = eventos
        ? await observeServiceOrigin(eventos, ctx.organizationId, contatoDoAlvo)
        : await observeServiceOrigin(ctx.supabase, ctx.organizationId, contatoDoAlvo);
    }

    const gravar = ctx.supabase
      .from(table)
      .update({ tags: nextTags })
      .eq("id", input.target_id)
      .eq("organization_id", ctx.organizationId);
    const resultado = versaoRevisada
      ? await gravar.eq("updated_at", versaoRevisada).select("id")
      : await gravar;
    if (resultado.error) throw new Error(falhaInterna(ctx, "crm_manage_tags.gravar", resultado.error));
    if (versaoRevisada && !resultado.data?.length) throw new Error("state_conflict");
    const via = versaoRevisada ? "assistente" : "mcp";

    const a = actorAudit(ctx);
    await audit({
      action: TAG_AUDIT_ACTION[input.target_kind],
      actorUserId: a.actorUserId,
      actorApiTokenId: ctx.apiTokenId,
      organizationId: ctx.organizationId,
      resourceType: input.target_kind,
      resourceId: input.target_id,
      requestId: ctx.requestId,
      metadata: { ...a.metadataActor, tags: nextTags, via },
    });

    if (eventoDeTag && addedTags.length > 0) {
      // Mesmo envelope da tela. A tag já está gravada: falha ao emitir vira log,
      // nunca desfaz a escrita nem derruba a ferramenta.
      const { error: emitErr } = await (eventos ?? ctx.supabase).rpc("emit_event", {
        p_event_type: eventoDeTag.eventType,
        p_entity_kind: eventoDeTag.entityKind,
        p_entity_id: input.target_id,
        p_payload: { added_tags: addedTags, tags: nextTags, service_origin: tagServiceOrigin },
        p_metadata: { request_id: ctx.requestId, ...a.metadataActor, via },
        p_organization_id: ctx.organizationId,
      });
      if (emitErr) {
        logger.error("[crm_manage_tags] emit_event falhou", {
          organization_id: ctx.organizationId,
          event_type: eventoDeTag.eventType,
          error: emitErr.message,
        });
      }
    }

    return { target_kind: input.target_kind, target_id: input.target_id, tags: nextTags };
}

// ---------------------------------------------------------------------------
// crm_set_conversation_sector (#3881)
// ---------------------------------------------------------------------------

const setSectorInputShape = {
  conversation_id: z.string().uuid(),
  /**
   * A fila de destino. UUID obrigatório de propósito: `null` limparia a
   * classificação, e limpar é gesto de gente na tela (a rota humana). Um modelo
   * que devolvesse nulo por erro de preenchimento apagaria a classificação da
   * conversa em silêncio.
   */
  sector_id: z.string().uuid().describe("id de um setor de atendimento desta organização"),
  /**
   * Opt-in explícito para reclassificar a conversa que uma PESSOA já classificou.
   * Desligado por padrão: a escolha manual vence a IA (regra de precedência da
   * `lib/atendimento/setor-da-conversa`).
   */
  sobrescrever_setor_manual: z.boolean().optional(),
};

/**
 * O motivo da recusa vira CÓDIGO na borda da ferramenta: o modelo lê o código e
 * o runtime o registra. O que NUNCA acontece é sucesso mudo — a ferramenta ou
 * grava, ou lança com o motivo.
 */
const RECUSA_DO_SETOR_MCP: Record<RecusaDoSetor, string> = {
  conversa_nao_encontrada: "conversation_not_found",
  setor_inexistente: "sector_not_found",
  conversa_encerrada: "conversation_closed",
  setor_manual_preservado: "sector_set_manually",
  limpeza_nao_permitida: "sector_required",
  setores_desligados: "sectors_module_off",
  falha_ao_gravar: "sector_write_failed",
};

export const crmSetConversationSector: McpToolDefinition<typeof setSectorInputShape> = {
  name: "crm_set_conversation_sector",
  description:
    "Coloca a conversa num SETOR (fila) de atendimento desta organização. Use na triagem, quando " +
    "você já entendeu o assunto: pedido de pagamento/boleto → o setor financeiro, viagem " +
    "internacional → o setor internacional. Recusa setor inexistente, conversa encerrada e " +
    "setor que uma pessoa escolheu à mão (a não ser com sobrescrever_setor_manual=true). " +
    "Se a conversa não tem dono, ela volta para a distribuição do setor. Registra auditoria " +
    "com o setor de origem e o de destino. Não muda quem é o responsável.",
  inputSchema: setSectorInputShape,
  category: "write",
  requiresRole: "agent",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const a = actorAudit(ctx);
    const resultado = await definirSetorDaConversa({
      // Service role: a IA não tem sessão. As três cercas viraram explícitas na
      // régua compartilhada (organização da fonte confiável, conversa conferida,
      // setor conferido dentro da organização) e a auditoria mora lá.
      db: ctx.supabase,
      organizationId: ctx.organizationId,
      conversationId: input.conversation_id,
      sectorId: input.sector_id,
      origem: "ia",
      sobrescreverSetorManual: input.sobrescrever_setor_manual === true,
      ator: {
        tipo: ctx.actor.type === "ai_agent" ? "ai_agent" : "api_token",
        userId: a.actorUserId,
        apiTokenId: ctx.apiTokenId,
        id: ctx.actor.id,
      },
      requestId: ctx.requestId,
    });
    if (!resultado.ok) throw new Error(RECUSA_DO_SETOR_MCP[resultado.motivo]);

    return {
      conversation_id: input.conversation_id,
      sector_id: resultado.para,
      previous_sector_id: resultado.de,
      changed: resultado.mudou,
      requeued: resultado.redistribuiu,
    };
  },
};

// ---------------------------------------------------------------------------
// crm_get_queue_status
// ---------------------------------------------------------------------------

const queueInputShape = {};

export const crmGetQueueStatus: McpToolDefinition<typeof queueInputShape> = {
  name: "crm_get_queue_status",
  description:
    "Snapshot da fila de atendimento da org: queue_size (conversas sem dono e abertas), " +
    "avg_wait_seconds (espera média desde a última mensagem do cliente) e " +
    "online_eligible_count (atendentes que podem puxar da fila agora). Read-only.",
  inputSchema: queueInputShape,
  category: "read",
  requiresRole: "agent",
  requiresScope: "mcp:read",
  handler: async (_input, ctx) => {
    try {
      return await getQueueStatus(ctx.supabase, ctx.organizationId, new Date());
    } catch (causa) {
      throw new Error(falhaInterna(ctx, "crm_get_queue_status", causa));
    }
  },
};
