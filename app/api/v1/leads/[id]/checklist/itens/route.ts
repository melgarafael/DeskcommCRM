import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * POST /api/v1/leads/[id]/checklist/itens — acrescenta um ITEM AVULSO ao
 * checklist de um card (#4717, item 6).
 *
 * Corpo: `{ "titulo": "Conferir o visto do consulado", "prazo": "2026-12-01T12:00:00Z" }`
 * (`prazo` opcional; ausente = item sem prazo).
 *
 * ─── O item avulso É uma tarefa, e a lista continua UMA ────────────────────
 *
 * A etapa que o plano não previa vira linha de `crm_tasks` — a mesma tabela do
 * resto do produto — e a marca `task_checklist_item_added` (com `source_id` = id
 * da tarefa) é o que a inclui na lista. Sem tabela nova, sem coluna nova: o ✔
 * dela é o ✔ da aba Tarefas, porque é o mesmo `status`.
 *
 * A tela que chama isto fica no painel do card, e o planejamento dela está
 * declarado no PR: `components/inbox` está em obra por outro PR.
 *
 * ─── Guardas ───────────────────────────────────────────────────────────────
 *
 * Escrita é `agent`+ e passa por `requireSupportWrite` antes de tudo; a sessão
 * precisa VER o negócio (`negocioVisivel`); e o card precisa JÁ ter checklist
 * (`sem_checklist`) — acrescentar etapa a uma lista que não existe inventaria
 * uma cadência de um item só (o motivo inteiro está em
 * `adicionarItemAvulsoAoChecklist`).
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { ok, fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { negocioVisivel } from "@/lib/cadencias/visibilidade";
import { portaDaAplicacao } from "@/lib/db";
import { traduzir } from "@/lib/i18n/dicionario";
import { logger } from "@/lib/logger";
import { adicionarItemAvulsoAoChecklist } from "@/lib/tarefas/checklist";
import { criarTarefaInterna } from "@/lib/tarefas/criar-tarefa";

export const dynamic = "force-dynamic";

const itemSchema = z.object({
  titulo: z.string().min(1).max(200),
  /** ISO-8601. `null`/ausente = item sem prazo. */
  prazo: z.string().datetime({ offset: true }).nullish(),
});

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const { id: leadId } = await ctx.params;

  const authz = await requireRole("agent", { requestId, resource: "crm_tasks" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);

  const parsed = itemSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return fail("validation_failed", t("Dados inválidos."), 422, {
      requestId,
      details: parsed.error.flatten().fieldErrors as Record<string, unknown>,
    });
  }

  const visivel = await negocioVisivel(authz.org.orgId, leadId);
  if (visivel === "erro") {
    return fail("internal_error", t("Erro ao acrescentar o item."), 500, { requestId });
  }
  if (!visivel) {
    return fail("resource_not_found", t("Negócio não encontrado."), 404, { requestId });
  }

  const db = portaDaAplicacao();
  const resultado = await adicionarItemAvulsoAoChecklist(
    db,
    {
      organizationId: authz.org.orgId,
      leadId,
      titulo: parsed.data.titulo,
      usuarioId: authz.user.id,
      prazo: parsed.data.prazo ?? null,
      origem: "tela:card",
    },
    (pedido) => criarTarefaInterna(db, pedido),
  );

  if (!resultado.ok) {
    if (resultado.codigo === "sem_checklist" || resultado.codigo === "negocio_fora_do_escopo") {
      return fail("resource_not_found", t("Checklist não encontrado para este negócio."), 404, {
        requestId,
      });
    }
    if (resultado.codigo === "titulo_vazio") {
      return fail("validation_failed", t("Dê um nome ao item do checklist."), 422, { requestId });
    }
    logger.error("[checklist/itens] item avulso falhou", {
      lead_id: leadId,
      organization_id: authz.org.orgId,
      error: resultado.erro,
      requestId,
    });
    return fail("internal_error", t("Erro ao acrescentar o item."), 500, { requestId });
  }

  return ok({ checklist: resultado.checklist, item: resultado.item }, { requestId });
}
