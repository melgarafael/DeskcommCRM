/**
 * POST /api/v1/hotelaria/propriedades/[id]/segredo — gira o segredo do webhook.
 *
 * O novo vai em texto SÓ nesta resposta; o antigo deixa de autenticar na hora
 * (a entrada decifra o que está gravado a cada entrega). Quem integra precisa
 * trocar no PMS/n8n — a tela pede confirmação antes. Audita
 * `hotelaria.secret_rotated` (sem o segredo, claro).
 */
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { audit } from "@/lib/audit";
import { logger } from "@/lib/logger";
import { encryptWebhookSecret } from "@/lib/webhooks/secrets";

import { abrirPorta, FRASE_DA_CIFRA, FRASE_DE_FALHA, FRASE_DO_HOTEL_DESCONHECIDO, gerarSegredo } from "../../../_configuracao";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

interface RouteCtx {
  params: Promise<{ id: string }>;
}

export async function POST(_req: NextRequest, ctx: RouteCtx): Promise<Response> {
  const negado = await requireSupportWrite();
  if (negado) return negado;
  const porta = await abrirPorta("manager");
  if (!porta.ok) return porta.response;
  const { admin, orgId, requestId, t, userId } = porta;
  const { id } = await ctx.params;
  if (!z.uuid().safeParse(id).success) return fail("not_found", t(FRASE_DO_HOTEL_DESCONHECIDO), 404, { requestId });

  const segredo = gerarSegredo();
  try {
    const cifrado = await encryptWebhookSecret(admin, segredo);
    if (!cifrado) return fail("encryption_unavailable", t(FRASE_DA_CIFRA), 422, { requestId });
    const { data, error } = await admin
      .from("hotelaria_propriedades")
      .update({ segredo_cifrado: cifrado, updated_at: new Date().toISOString() })
      .eq("organization_id", orgId)
      .eq("id", id)
      .select("id");
    if (error) throw new Error(error.message);
    if (!data || (data as unknown[]).length === 0) {
      return fail("not_found", t(FRASE_DO_HOTEL_DESCONHECIDO), 404, { requestId });
    }
  } catch (erro) {
    logger.error("[hotelaria.segredo] giro falhou", {
      requestId,
      organization_id: orgId,
      propriedade_id: id,
      erro: erro instanceof Error ? erro.message : String(erro),
    });
    return fail("internal_error", t(FRASE_DE_FALHA), 500, { requestId });
  }

  void audit({
    action: "hotelaria.secret_rotated",
    actorUserId: userId,
    organizationId: orgId,
    resourceType: "hotelaria_propriedade",
    resourceId: id,
    requestId,
  });
  return ok({ segredo }, { requestId });
}
