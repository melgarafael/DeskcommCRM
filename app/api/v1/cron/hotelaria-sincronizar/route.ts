/**
 * GET/POST /api/v1/cron/hotelaria-sincronizar — o robô de sincronização do
 * módulo opcional `hotelaria` (T4 de docs/superpowers/plans/2026-12-03-hotelaria.md).
 *
 * A cada 10 minutos (agendado em `docker/scheduler/entrypoint.sh`) UMA
 * propriedade cujo adaptador sabe buscar no PMS relê o que mudou. A regra mora
 * em `lib/hotelaria/sincronizacao.ts`; esta rota é só a borda.
 *
 * Módulo não instalado: sai na primeira pergunta, sem tocar nas tabelas dele
 * (que nem existem). Hoje nenhum adaptador registrado sincroniza, e a rodada
 * sai sem ler tabela nenhuma. Rodada que não mexeu em propriedade nenhuma não
 * audita (CLAUDE.md, seção de audit log).
 *
 * Auth: mesmo contrato dos demais crons (Bearer INTERNAL_CRON_SECRET|
 * INTERNAL_SECRET, fail-closed).
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { autorizaCron } from "@/lib/auth/cron-auth";
import { sincronizarUmaPropriedade } from "@/lib/hotelaria/sincronizacao";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

async function handle(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  if (!autorizaCron(req)) {
    return fail("forbidden", "Cron secret missing or invalid.", 403, { requestId });
  }
  const admin = createAdminClient();
  if (!(await moduloLigado(admin, "hotelaria"))) return ok({ pulado: "modulo_desligado" }, { requestId });

  let resultado;
  try {
    resultado = await sincronizarUmaPropriedade(admin, requestId);
  } catch (err) {
    logger.error("[hotelaria.sincronizar] rodada falhou", {
      requestId,
      erro: err instanceof Error ? err.message : String(err),
    });
    return fail("internal_error", "Failed to sync hotel properties.", 500, { requestId });
  }

  if (resultado.examinadas > 0) {
    void audit({
      action: "cron.hotelaria_sync",
      organizationId: null,
      bypassedRls: true,
      requestId,
      metadata: { ...resultado },
    });
  }
  return ok(resultado, { requestId });
}

export async function GET(req: NextRequest): Promise<Response> {
  return handle(req);
}

export async function POST(req: NextRequest): Promise<Response> {
  return handle(req);
}
