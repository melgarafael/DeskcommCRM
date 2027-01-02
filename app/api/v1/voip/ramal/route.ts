/**
 * GET/PUT/DELETE /api/v1/voip/ramal — o ramal de QUEM ESTÁ LOGADO.
 *
 * Não recebe `user_id`: a pessoa é a da sessão e a empresa é a ativa. O ramal de outra
 * pessoa se mexe em `/api/v1/voip/ramais/[user_id]`, que exige administrador.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createClient } from "@/lib/supabase/server";
import { COLUNAS_DO_RAMAL } from "@/lib/voip/ramais/guardar";
import { seRamaisDesligados } from "@/lib/voip/ramais/modulo";
import { apagarRamalDaPessoa, salvarRamalDaPessoa } from "@/lib/voip/ramais/rota";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("agent", { requestId, resource: "voip_ramais" });
  if (!authz.ok) return authz.response;
  const desligado = await seRamaisDesligados(authz.org.orgId, requestId);
  if (desligado) return desligado;

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("voip_ramais")
    .select(COLUNAS_DO_RAMAL)
    .eq("organization_id", authz.org.orgId)
    .eq("user_id", authz.user.id)
    .maybeSingle();
  if (error) return fail("internal_error", "Erro ao consultar o ramal.", 500, { requestId });
  return ok(data ?? null, { requestId });
}

export async function PUT(req: NextRequest): Promise<Response> {
  const negado = await requireSupportWrite();
  if (negado) return negado;
  const requestId = randomUUID();
  const authz = await requireRole("agent", { requestId, resource: "voip_ramais" });
  if (!authz.ok) return authz.response;
  return salvarRamalDaPessoa(req, {
    orgId: authz.org.orgId,
    userId: authz.user.id,
    autorId: authz.user.id,
    requestId,
  });
}

export async function DELETE(): Promise<Response> {
  const negado = await requireSupportWrite();
  if (negado) return negado;
  const requestId = randomUUID();
  const authz = await requireRole("agent", { requestId, resource: "voip_ramais" });
  if (!authz.ok) return authz.response;
  return apagarRamalDaPessoa({
    orgId: authz.org.orgId,
    userId: authz.user.id,
    autorId: authz.user.id,
    requestId,
  });
}
