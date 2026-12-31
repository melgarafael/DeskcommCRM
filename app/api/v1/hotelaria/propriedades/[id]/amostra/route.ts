/**
 * POST /api/v1/hotelaria/propriedades/[id]/amostra — liga ou desliga a captura
 * de uma reserva de exemplo para a tela do tradutor.
 *
 * Ligada, a próxima entrega autenticada no webhook é GUARDADA (não processada)
 * e a tela a mostra em árvore. Ligar recomeça do zero; desligar APAGA a amostra
 * (`hotelaria_propriedades_amostra_so_capturando`: a amostra não sobrevive ao
 * fim da captura). Audita `hotelaria.sample_capture_changed`.
 */
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { audit } from "@/lib/audit";
import { logger } from "@/lib/logger";

import { abrirPorta, corpoJson, FRASE_DE_FALHA, FRASE_DO_HOTEL_DESCONHECIDO } from "../../../_configuracao";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

interface RouteCtx {
  params: Promise<{ id: string }>;
}

const corpoSchema = z.strictObject({ capturando: z.boolean() });

export async function POST(req: NextRequest, ctx: RouteCtx): Promise<Response> {
  const negado = await requireSupportWrite();
  if (negado) return negado;
  const porta = await abrirPorta("manager");
  if (!porta.ok) return porta.response;
  const { admin, orgId, requestId, t, userId } = porta;
  const { id } = await ctx.params;
  if (!z.uuid().safeParse(id).success) return fail("not_found", t(FRASE_DO_HOTEL_DESCONHECIDO), 404, { requestId });

  const corpo = corpoSchema.safeParse(await corpoJson(req));
  if (!corpo.success) return fail("validation_error", t("Dados inválidos."), 422, { requestId });
  const { capturando } = corpo.data;

  try {
    const { data, error } = await admin
      .from("hotelaria_propriedades")
      .update({ capturando_amostra: capturando, amostra: null, amostra_em: null, updated_at: new Date().toISOString() })
      .eq("organization_id", orgId)
      .eq("id", id)
      .select("id");
    if (error) throw new Error(error.message);
    if (!data || (data as unknown[]).length === 0) {
      return fail("not_found", t(FRASE_DO_HOTEL_DESCONHECIDO), 404, { requestId });
    }
  } catch (erro) {
    logger.error("[hotelaria.amostra] gravação falhou", {
      requestId,
      organization_id: orgId,
      propriedade_id: id,
      erro: erro instanceof Error ? erro.message : String(erro),
    });
    return fail("internal_error", t(FRASE_DE_FALHA), 500, { requestId });
  }

  void audit({
    action: "hotelaria.sample_capture_changed",
    actorUserId: userId,
    organizationId: orgId,
    resourceType: "hotelaria_propriedade",
    resourceId: id,
    requestId,
    metadata: { capturando },
  });
  return ok({ capturando, amostra: null }, { requestId });
}
