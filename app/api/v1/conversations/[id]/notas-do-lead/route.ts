/**
 * GET /api/v1/conversations/[id]/notas-do-lead — as notas do lead/contato desta
 * conversa: as desta conversa, as das conversas irmãs (mesmo contato e contatos
 * do mesmo negócio) e as notas do negócio (resumo do 3C, integrações).
 *
 * Só de sessão e só leitura: nada aqui escreve, e nenhuma nota muda de lugar.
 * O cliente é o da SESSÃO (nunca o admin) — a RLS decide o que volta, como em
 * `GET .../notes`. Ver `lib/conversas/carregar-notas-do-lead.ts`.
 *
 * Read-only ⇒ sem audit (mesma regra das rotas irmãs de leitura).
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { carregarNotasDoLead } from "@/lib/conversas/carregar-notas-do-lead";
import { traduzir } from "@/lib/i18n/dicionario";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function GET(_req: NextRequest, { params }: RouteParams): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("agent", { requestId, resource: "conversation_notes" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const { id } = await params;

  const supabase = await createClient();
  const r = await carregarNotasDoLead(supabase, authz.org.orgId, id);
  if (!r.ok) {
    return r.motivo === "conversa_nao_encontrada"
      ? fail("not_found", t("Conversa não encontrada."), 404, { requestId })
      : fail("internal_error", "Erro ao listar notas.", 500, { requestId });
  }
  return ok(r.notas, { requestId });
}
