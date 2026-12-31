import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { autorizaCron } from "@/lib/auth/cron-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { baterRelogio } from "@/lib/trabalhadores/relogio";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** Uma vez por minuto. Sem o módulo, sai na primeira pergunta: as tabelas nem existem. */
async function handle(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  if (!autorizaCron(req)) return fail("forbidden", "Cron secret missing or invalid.", 403, { requestId });
  const rodada = await baterRelogio(createAdminClient(), requestId);
  if (!rodada) return ok({ pulado: "modulo_desligado" }, { requestId });

  const { feitos, falharam } = rodada;
  const houveEfeito = Object.values(feitos).some((n) => n > 0);
  if (houveEfeito) {
    void audit({
      action: "cron.trabalhadores_clock",
      organizationId: null,
      bypassedRls: true,
      requestId,
      metadata: { feitos, falharam },
    });
  }
  if (falharam.length > 0) return fail("internal_error", "A step failed.", 500, { requestId, details: { feitos, falharam } });
  return ok({ feitos }, { requestId });
}

export async function GET(req: NextRequest): Promise<Response> {
  return handle(req);
}

export async function POST(req: NextRequest): Promise<Response> {
  return handle(req);
}
