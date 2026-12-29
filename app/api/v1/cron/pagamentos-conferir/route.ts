/** O relógio da conferência de pagamentos (ADR-0009, desenho §8.4). Só audita a rodada que mudou alguma coisa. */
import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { autorizaCron } from "@/lib/auth/cron-auth";
import { logger } from "@/lib/logger";
import { rodadaDePagamentos } from "@/lib/pagamentos/rodada";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

async function handle(req: NextRequest) {
  const requestId = randomUUID();
  if (!autorizaCron(req)) return fail("forbidden", "Cron secret missing or invalid.", 403, { requestId });
  const resumo = await rodadaDePagamentos(createAdminClient(), requestId);
  const efeito = resumo.mudaram + resumo.adotadas + resumo.vencidas + resumo.lembretes + resumo.avisos + resumo.aposentadas;
  if (efeito > 0) {
    await audit({
      action: "pagamento.rodada",
      actorUserId: null,
      bypassedRls: true,
      resourceType: "pagamento_recebimento",
      requestId,
      metadata: { ...resumo },
    });
  }
  if (resumo.falhas > 0) logger.warn("pagamentos.rodada_com_falhas", { falhas: resumo.falhas });
  return ok(resumo, { requestId });
}

export const GET = handle;
export const POST = handle;
