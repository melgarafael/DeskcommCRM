/** O corpo comum das duas portas de escrita de ramal: a da própria pessoa e a do administrador. */
import type { NextRequest } from "next/server";

import { ApiError } from "@/lib/api/types";
import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { validateRequest } from "@/lib/schemas/_validate";
import { salvarRamalSchema, type SalvarRamal } from "@/lib/schemas/ramais";
import { createAdminClient } from "@/lib/supabase/admin";

import { guardarRamal } from "./guardar";
import { seRamaisDesligados } from "./modulo";

interface Alvo {
  orgId: string;
  userId: string;
  autorId: string;
  requestId: string;
}

export async function salvarRamalDaPessoa(req: NextRequest, alvo: Alvo): Promise<Response> {
  const { requestId } = alvo;
  const desligado = await seRamaisDesligados(alvo.orgId, requestId);
  if (desligado) return desligado;

  let dados: SalvarRamal;
  try {
    dados = await validateRequest(salvarRamalSchema, req);
  } catch (err) {
    if (err instanceof ApiError) {
      return fail(err.code, err.message, err.status, {
        details: err.details as Record<string, unknown> | undefined,
        requestId,
      });
    }
    throw err;
  }

  const r = await guardarRamal({ admin: createAdminClient(), ...alvo, dados });
  if (r.ok) return ok(r.ramal, { requestId });
  switch (r.motivo) {
    case "senha_obrigatoria":
      return fail("password_required", "Informe a senha do ramal.", 422, { requestId });
    case "ramal_em_uso":
      return fail("ramal_em_uso", "Esse ramal já está com outra pessoa da equipe.", 409, { requestId });
    case "fora_da_equipe":
      return fail("not_found", "Essa pessoa não faz parte da equipe.", 404, { requestId });
    case "agente_invalido":
      return fail("not_found", "Agente não encontrado.", 404, { requestId });
    default:
      return fail("internal_error", "Erro ao salvar o ramal.", 500, { requestId });
  }
}

export async function apagarRamalDaPessoa(alvo: Alvo): Promise<Response> {
  const { requestId, orgId, userId } = alvo;
  const desligado = await seRamaisDesligados(orgId, requestId);
  if (desligado) return desligado;
  const { data, error } = await createAdminClient()
    .from("voip_ramais")
    .delete()
    .eq("organization_id", orgId)
    .eq("user_id", userId)
    .select("id, ramal")
    .maybeSingle();
  if (error) return fail("internal_error", "Erro ao remover o ramal.", 500, { requestId });
  if (!data) return fail("not_found", "Ramal não encontrado.", 404, { requestId });
  await audit({
    action: "voip_ramal.deleted",
    actorUserId: alvo.autorId,
    organizationId: orgId,
    resourceType: "voip_ramais",
    resourceId: data.id,
    requestId,
    metadata: { user_id: userId, ramal: data.ramal },
  });
  return ok({ id: data.id }, { requestId });
}
