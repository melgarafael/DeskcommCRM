import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * POST /api/v1/conversations/[id]/release — atendente solta a conversa que
 * havia assumido. Volta status='open' e limpa assignee.
 *
 * Só funciona se o caller for o atual `assigned_to_user_id` (filtro no
 * UPDATE). RLS adiciona isolamento de tenant.
 *
 * G3-01: a mudança de dono acontece via rpc `fn_conversation_assign`
 * (migration 0031) — UPDATE condicional + evento `reason='release'` em
 * `conversation_assignment_events` na MESMA transação.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";

import { audit } from "@/lib/audit";
import { registrarTrocaDeComando } from "@/lib/inbox/atividade-de-comando";
import { ok, fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { createClient } from "@/lib/supabase/server";
import type { Conversation } from "@/lib/types/messaging";
import { traduzir } from "@/lib/i18n/dicionario";
import { patchDaConversa } from "@/lib/conversations/patch-da-conversa";
import { conversaSemMensagemDireta } from "@/lib/inbox/travas-do-composer";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

interface RouteCtx {
  params: Promise<{ id: string }>;
}

export async function POST(_req: NextRequest, ctx: RouteCtx): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const { id } = await ctx.params;
  const supabase = await createClient();

  // spec 13 §4: escrita é agent+ (viewer é read-only).
  const authz = await requireRole("agent", { requestId, resource: "conversations" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const user = authz.user;

  const { data, error } = await supabase.rpc("fn_conversation_assign", {
    p_organization_id: authz.org.orgId,
    p_conversation_id: id,
    // Release: volta à fila. A função aceita null (types gerados não expõem a nulabilidade do arg).
    p_to_user_id: null as unknown as string,
    p_reason: "release",
    p_expected_assignee: user.id,
    p_enforce_expected: true,
  });

  if (error) {
    return fail("internal_error", error.message, 500, { requestId });
  }
  const row = data?.[0];
  if (!row) {
    return fail("state_conflict", t("Você não está atribuído a essa conversa."), 409, { requestId });
  }

  const conv = row as unknown as Conversation;

  await audit({
    action: "conversation.released",
    actorUserId: user.id,
    organizationId: conv.organization_id,
    resourceType: "conversation",
    resourceId: conv.id,
    requestId,
  });

  // Liberar devolve o comando ao automático desde a 0173 (a RPC limpa
  // `bot_silenced_until`), então a linha na timeline não é decoração: ela é o
  // registro de que o cliente voltou a ser atendido por máquina.
  await registrarTrocaDeComando({
    supabase,
    organizationId: conv.organization_id,
    conversationId: conv.id,
    contactId: conv.contact_id,
    tipo: "conversation_released",
    actor: { type: "user", id: user.id, role: authz.org.role },
    // Canônico em português: quem traduz é a LEITURA (`t(item.reason)`). Ver o
    // bloco "vocabulario de dominio persistido" em `lib/i18n/dicionario.ts`.
    motivo: "Liberou a conversa de volta para a fila",
  });

  // Liberar NÃO passa por `devolverAtendimentoAoAgente`: o `fn_conversation_assign`
  // limpa `bot_silenced_until` na própria RPC quando não houve escalação. Numa
  // conversa sem mensagem direta (comentário do YouTube, #5756) a IA não tem por
  // onde responder, então o silêncio volta logo depois — nada emite turno entre
  // as duas escritas (`ai.handoff_resolved` só nasce na devolução).
  //
  // Pelo client ADMIN, e não o do request: com `visibility_mode = 'own'` a
  // conversa liberada deixa de ser visível para o agente que a liberou, e a RLS
  // recusaria o patch — a liberação já gravada, a IA religada (falha aberta).
  // O escopo vem da autorização e do resultado da RPC (que casou `id` do path
  // com a organização ativa), nunca do body. Auditoria e linha do tempo já foram
  // gravadas acima: a falha abaixo não apaga o rastro do que aconteceu.
  if (conversaSemMensagemDireta(conv as { metadata?: Record<string, unknown> | null })) {
    const calada = await patchDaConversa(createAdminClient(), {
      organizationId: authz.org.orgId,
      conversationId: conv.id,
      colunas: { bot_silenced_until: "infinity" },
    });
    if (!calada.ok) {
      logger.error("[conversations.release] comentário do YouTube liberado sem o silêncio da IA", {
        conversation_id: conv.id,
        organization_id: authz.org.orgId,
        motivo: calada.motivo,
        requestId,
      });
      return fail(
        "internal_error",
        t("A conversa foi liberada, mas não consegui manter a IA desligada neste comentário do YouTube. Use Pausar o automático na conversa."),
        500,
        { requestId },
      );
    }
    return ok({ ...conv, bot_silenced_until: "infinity" }, { requestId });
  }

  return ok(conv, { requestId });
}
