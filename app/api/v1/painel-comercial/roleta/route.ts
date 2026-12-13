/**
 * POST /api/v1/painel-comercial/roleta — as ações da roleta de corretores.
 *
 * `acao`:
 *  - `atribuir`: confirma o próximo da vez (conta na roleta). `esperado_id` é o
 *    próximo que a tela mostrou; se mudou no meio do caminho, 409.
 *  - `pular`: o próximo (`pulado_id`) fica para a seguinte; o lead vai para quem
 *    vem depois dele, e o pulado continua sendo o próximo.
 *  - `manual`: fora da roleta, com motivo obrigatório; não conta.
 *  - `zerar_ciclo`: move o início do ciclo da fila (gestor). Nada é apagado.
 *
 * Papel: o mínimo configurado no painel (padrão `manager`); zerar ciclo é
 * sempre `manager`+. O corretor vai para os campos do lead (o dono não muda) e
 * o log fica no lead, no servidor, sob trava da fila (`lib/painel-comercial/roleta-servidor.ts`).
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { logger } from "@/lib/logger";
import { alcancaPapel, PAPEL_DA_CONFIGURACAO, portaDaRota } from "@/lib/painel-comercial/porta";
import {
  ErroDaRoleta,
  executarAcaoDaRoleta,
  MAX_MOTIVO,
  zerarCicloDaFila,
} from "@/lib/painel-comercial/roleta-servidor";

export const dynamic = "force-dynamic";

const fila = z.string().min(1).max(40);
const id = z.guid();
const pessoa = z.string().min(1).max(40);
const motivo = z.string().max(MAX_MOTIVO * 2);

const Body = z.discriminatedUnion("acao", [
  z.object({ acao: z.literal("atribuir"), fila_id: fila, lead_id: id, esperado_id: pessoa.nullish() }),
  z.object({ acao: z.literal("pular"), fila_id: fila, lead_id: id, pulado_id: pessoa, motivo: motivo.nullish() }),
  z.object({ acao: z.literal("manual"), fila_id: fila, lead_id: id, corretor_id: pessoa, motivo }),
  z.object({ acao: z.literal("zerar_ciclo"), fila_id: fila }),
]);

export async function POST(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const porta = await portaDaRota(requestId);
  if (!porta.ok) return porta.response;
  const { t, org, user } = porta;

  const lido = Body.safeParse(await req.json().catch(() => null));
  if (!lido.success) {
    return fail("validation_failed", t("Corpo inválido."), 422, {
      requestId,
      details: { issues: lido.error.issues },
    });
  }
  const corpo = lido.data;
  const agora = new Date();

  try {
    if (corpo.acao === "zerar_ciclo") {
      if (!alcancaPapel(org.role, PAPEL_DA_CONFIGURACAO)) {
        return fail("forbidden", t("Só a gestão zera o ciclo da roleta."), 403, { requestId });
      }
      const nova = await zerarCicloDaFila(getRequestPool(), org.orgId, corpo.fila_id, agora);
      void audit({
        action: "painel_comercial.cycle_reset",
        actorUserId: user.id,
        organizationId: org.orgId,
        resourceType: "organizations",
        resourceId: org.orgId,
        requestId,
        metadata: { fila_id: corpo.fila_id, ciclo_desde: nova.ciclo_desde },
      });
      return ok({ fila_id: corpo.fila_id, ciclo_desde: nova.ciclo_desde }, { requestId });
    }

    const resultado = await executarAcaoDaRoleta(getRequestPool(), {
      ...corpo,
      organizationId: org.orgId,
      actorUserId: user.id,
      agora,
    });
    void audit({
      action: "painel_comercial.roulette_assigned",
      actorUserId: user.id,
      organizationId: org.orgId,
      resourceType: "crm_leads",
      resourceId: resultado.lead_id,
      requestId,
      metadata: {
        tipo: resultado.tipo,
        fila_id: resultado.fila_id,
        corretor_id: resultado.corretor_id,
        pulado_id: resultado.pulado_id,
        corretor_anterior: resultado.corretor_anterior,
      },
    });
    return ok(resultado, { requestId });
  } catch (erro) {
    if (erro instanceof ErroDaRoleta) {
      return fail(erro.codigo, t(erro.message), erro.status, { requestId });
    }
    logger.error("painel_comercial.roleta_falhou", {
      organization_id: org.orgId,
      erro: erro instanceof Error ? erro.message : String(erro),
    });
    return fail("internal_error", t("Não foi possível concluir a ação. Tente novamente."), 500, { requestId });
  }
}
