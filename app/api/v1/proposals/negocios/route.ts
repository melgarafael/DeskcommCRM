/** GET /api/v1/proposals/negocios?q= — os negócios da busca de "Nova proposta". */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { traduzir } from "@/lib/i18n/dicionario";
import { logger } from "@/lib/logger";
import { buscarNegociosParaProposta } from "@/lib/propostas/buscar-negocios";
import { sePropostasDesligadas } from "@/lib/propostas/porta";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const TAMANHO_MAXIMO_DA_BUSCA = 160;

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("agent", { requestId, resource: "crm_proposals" });
  if (!authz.ok) return authz.response;
  const desligada = await sePropostasDesligadas(authz.org.orgId, requestId);
  if (desligada) return desligada;

  const busca = req.nextUrl.searchParams.get("q")?.trim().slice(0, TAMANHO_MAXIMO_DA_BUSCA) ?? "";
  try {
    // Cliente da SESSÃO: a RLS decide quais negócios esta pessoa enxerga.
    const negocios = await buscarNegociosParaProposta(await createClient(), authz.org.orgId, busca);
    return ok(negocios, { requestId });
  } catch (erro) {
    logger.error("proposals.negocios: busca falhou", {
      requestId,
      orgId: authz.org.orgId,
      error: (erro as { message?: string }).message ?? "erro desconhecido",
    });
    return fail("internal_error", traduzir("Não foi possível buscar os negócios.", authz.user.idioma), 500, {
      requestId,
    });
  }
}
