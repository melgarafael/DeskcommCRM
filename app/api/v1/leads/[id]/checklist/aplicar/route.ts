import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * POST /api/v1/leads/[id]/checklist/aplicar — aplica um PLANO à mão no card
 * (#4717, item 6).
 *
 * Corpo: `{ "plano_id": "<id de settings.task_plans[]>" }`.
 *
 * ─── O que muda em relação à automação ─────────────────────────────────────
 *
 * A ação `apply_task_plan` já aplicava um plano por regra. O que faltava era a
 * MESMA coisa por gesto: o operador abrir o card e escolher a cadência. Nada de
 * regra nova aqui — a chamada é `aplicarPlanoDeTarefas`, a mesma função da ação,
 * com `origem: "tela:card"` na marca `task_plan_applied`. Duas implementações
 * divergiriam no primeiro ajuste (uma aplicaria duas vezes, a outra não).
 *
 * A idempotência é a da função: o mesmo plano no mesmo card devolve
 * `ja_aplicado: true` e `200`, com a lista atual — repetir o clique não duplica
 * etapa. Plano que não existe na organização é `404`, e negócio de outra
 * organização também (a guarda `negocioVisivel` responde antes de qualquer
 * leitura).
 *
 * ─── Por que a rota é separada do GET ──────────────────────────────────────
 *
 * O GET (`../route.ts`) é a leitura do painel e nasceu na fase 1; esta rota é
 * escrita. Separá-las mantém a régua de cada uma escrita uma vez: leitura é
 * `viewer`, escrita é `agent`+ — e a escrita ainda passa por `requireSupportWrite`
 * antes de tudo, como toda rota mutante.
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
import { lerChecklistDoNegocio } from "@/lib/tarefas/checklist";
import { aplicarPlanoDeTarefas } from "@/lib/tarefas/plano";

export const dynamic = "force-dynamic";

const aplicarSchema = z.object({
  plano_id: z.string().min(1).max(200),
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

  const parsed = aplicarSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return fail("validation_failed", t("Dados inválidos."), 422, {
      requestId,
      details: parsed.error.flatten().fieldErrors as Record<string, unknown>,
    });
  }

  const visivel = await negocioVisivel(authz.org.orgId, leadId);
  if (visivel === "erro") {
    return fail("internal_error", t("Erro ao aplicar o checklist."), 500, { requestId });
  }
  if (!visivel) {
    return fail("resource_not_found", t("Negócio não encontrado."), 404, { requestId });
  }

  const aplicacao = await aplicarPlanoDeTarefas(portaDaAplicacao(), {
    organizationId: authz.org.orgId,
    leadId,
    planoId: parsed.data.plano_id,
    origem: "tela:card",
    requestId,
  });

  if (!aplicacao.ok) {
    if (aplicacao.codigo === "plano_nao_encontrado" || aplicacao.codigo === "sem_alvo") {
      return fail("resource_not_found", t("Plano não encontrado."), 404, { requestId });
    }
    logger.error("[checklist/aplicar] aplicação do plano falhou", {
      lead_id: leadId,
      organization_id: authz.org.orgId,
      plano_id: parsed.data.plano_id,
      codigo: aplicacao.codigo,
      error: aplicacao.erro,
      requestId,
    });
    return fail("internal_error", t("Erro ao aplicar o checklist."), 500, { requestId });
  }

  const leitura = await lerChecklistDoNegocio(portaDaAplicacao(), {
    organizationId: authz.org.orgId,
    leadId,
  });
  if (!leitura.ok) {
    logger.error("[checklist/aplicar] leitura do checklist falhou depois de aplicar", {
      lead_id: leadId,
      organization_id: authz.org.orgId,
      error: leitura.erro,
      requestId,
    });
    return fail("internal_error", t("Erro ao aplicar o checklist."), 500, { requestId });
  }

  // Sem `audit` aqui de propósito: a trilha desta escrita é a PRÓPRIA marca
  // `task_plan_applied` na linha do tempo do negócio, que grava o ator e o
  // `plano_id` — a mesma que a ação de automação usa. Duas trilhas para o mesmo
  // fato foi o defeito que a fase 1 evitou.

  return ok(
    { checklist: leitura.checklist, ja_aplicado: aplicacao.ja_aplicado },
    { requestId },
  );
}