/**
 * GET /api/v1/mensagens-agendadas/modo-de-teste?conversation_id=…  — a agendada
 *     desta conversa seria barrada pelo modo de teste do número? (#6926)
 *
 * A sessão prova primeiro que enxerga a conversa (RLS). Só depois o servidor lê a
 * configuração do canal, e a resposta é um booleano: a lista de teste tem
 * telefones, e só administrador a lê.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/require-role";
import { ok, fail } from "@/lib/api/wrappers";
import { agendadaSeraBarradaPeloModoDeTeste } from "@/lib/agendamento-mensagem/modo-de-teste";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const auth = await requireRole("agent", { requestId, resource: "mensagens_agendadas" });
  if (!auth.ok) return auth.response;
  const conversationId = req.nextUrl.searchParams.get("conversation_id");
  if (!z.uuid().safeParse(conversationId).success) {
    return fail("validation_failed", "conversation_id inválido.", 422, { requestId });
  }

  const organizationId = auth.org.orgId;
  const sessao = await createClient();
  const { data: conversa, error } = await sessao
    .from("conversations")
    .select("id, contact_id, channel_session_id")
    .eq("id", conversationId as string)
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (error) return fail("internal_error", "Erro ao ler a conversa.", 500, { requestId });
  if (!conversa?.contact_id || !conversa.channel_session_id) {
    return fail("not_found", "Conversa não encontrada.", 404, { requestId });
  }

  try {
    const seraBarrada = await agendadaSeraBarradaPeloModoDeTeste(createAdminClient(), {
      organizationId,
      conversationId: conversa.id,
      contactId: conversa.contact_id,
      channelSessionId: conversa.channel_session_id,
    });
    return ok({ sera_barrada: seraBarrada }, { requestId });
  } catch (err) {
    logger.warn("agendadas: não foi possível conferir o modo de teste do número", {
      organization_id: organizationId,
      request_id: requestId,
      detail: err instanceof Error ? err.message : "erro_desconhecido",
    });
    return fail("internal_error", "Erro ao conferir o modo de teste do número.", 500, { requestId });
  }
}
