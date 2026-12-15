/**
 * GET/POST /api/v1/cron/recover-lost-stage-events — a rede de segurança da CAPI.
 *
 * O emissor de `lead.stage_changed` é fire-and-forget (gap G1 do plano Meta):
 * o `rpc("emit_event")` corre depois do UPDATE do card, e se o processo cai —
 * ou a rede de PostgREST falha — entre os dois, o movimento ficou no banco mas
 * o evento não existiu nunca, e a conversão da Meta/Google não sai. Esta
 * varredura detecta o estado exato — card num estágio de conversão, com uma
 * mudança de etapa cuja linha do evento se perdeu — e reemite a linha em
 * `event_log`; quem a drena é o `event-log-drain` já existente, e quem envia
 * a conversão é o consumidor de etapa já registrado.
 *
 * O `fn_org_operante` no SQL (via `lib/conversoes/recuperacao-etapa.ts`) é a
 * régua de organização parada: a org suspensa não reabre evento nem gasta
 * conversão; quando volta a `active` a rodada seguinte a alcança.
 *
 * Barata: uma consulta por rodada (anti-join vazio na maioria das
 * instalações), só reemite para estágio com regra da Meta ou do Google ligada,
 * e só audita a rodada que recuperou alguma linha.
 *
 * Auth: Bearer INTERNAL_CRON_SECRET | INTERNAL_SECRET (fail-closed). Agendada
 * no `scheduler` (docker/scheduler/entrypoint.sh).
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { autorizaCron } from "@/lib/auth/cron-auth";
import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import { logger } from "@/lib/logger";
import {
  recuperarEventosDeEtapaPerdidos,
  type RecupEtapaResult,
} from "@/lib/conversoes/recuperacao-etapa";

export const dynamic = "force-dynamic";

async function handle(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  if (!autorizaCron(req)) {
    return fail("forbidden", "Cron secret missing or invalid.", 403, { requestId });
  }

  let pool: ReturnType<typeof getRequestPool>;
  try {
    pool = getRequestPool();
  } catch {
    // Sem `SUPABASE_DB_URL` não há pool direto: a rede degrada (o `drain` segue
    // pelo PostgREST, que é a porta normal). Não é erro da instalação.
    return ok({ pulado: "sem_conexao_direta" }, { requestId });
  }

  let resultado: RecupEtapaResult;
  try {
    resultado = await recuperarEventosDeEtapaPerdidos(pool);
  } catch (err) {
    const detalhe = err instanceof Error ? err.message : String(err);
    logger.error("[recover-lost-stage-events] varredura falhou", { error: detalhe, requestId });
    return fail("internal_error", detalhe, 500, { requestId });
  }

  // Rodada que não recuperou nada não é mutação e não ocupa linha de auditoria.
  if (resultado.recuperados > 0) {
    void audit({
      action: "conversao.stage_event_recuperado",
      organizationId: null,
      bypassedRls: true,
      metadata: {
        recuperados: resultado.recuperados,
        por_organizacao: resultado.por_organizacao,
      },
      requestId,
    });
  }

  return ok({ ...resultado }, { requestId });
}

export const GET = handle;
export const POST = handle;
