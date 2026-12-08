/**
 * GET /api/v1/tasks/checklists — os checklists da organização AGRUPADOS POR CARD
 * (#4717, item 3).
 *
 * É a leitura da visão "por card" da aba Tarefas: cada negócio que recebeu um
 * plano, com as etapas na ordem da cadência, o progresso e o estado de cada
 * item — a mesma lista do painel do Inbox, sem abrir card nenhum.
 *
 * ─── Por que uma rota, e não a lista de tarefas ────────────────────────────
 *
 * A lista (`/api/v1/tasks`) devolve tarefas soltas: ela não sabe a ORDEM do
 * plano nem quais tarefas são etapas. Quem sabe é a marca `task_plan_applied`,
 * lida por `lib/tarefas/checklist.ts` — e é a MESMA função que monta o painel do
 * card. Uma conta de progresso escrita aqui faria a aba e o card discordarem.
 *
 * ─── Régua ─────────────────────────────────────────────────────────────────
 *
 * `viewer` é o piso: ver o checklist é ver o card, a mesma régua da leitura de
 * um card. A leitura vai pelo client da SESSÃO (RLS): o recorte de quem vê o
 * quê é o do banco, não uma segunda regra escrita aqui.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";

import { ok, fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { traduzir } from "@/lib/i18n/dicionario";
import { logger } from "@/lib/logger";
import { createClient } from "@/lib/supabase/server";
import { lerChecklistsPorCard } from "@/lib/tarefas/checklists-por-card";

export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("viewer", { requestId, resource: "crm_tasks" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);

  const sessao = await createClient();
  const resultado = await lerChecklistsPorCard(sessao, authz.org.orgId);
  if (!resultado.ok) {
    logger.error("[checklist/por-card] leitura falhou", {
      organization_id: authz.org.orgId,
      error: resultado.erro,
      requestId,
    });
    return fail("internal_error", t("Erro ao carregar os checklists."), 500, { requestId });
  }

  return ok({ cards: resultado.cards }, { requestId });
}
