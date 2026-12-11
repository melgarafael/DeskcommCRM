/**
 * POST /api/v1/hotelaria/propriedades/[id]/previa — traduz a amostra capturada
 * com o tradutor que está na tela, SEM gravar nada.
 *
 * É a resposta do R4 do plano (agência configurando às cegas): o erro de
 * tradução aparece por campo, na tela, antes de a primeira reserva real chegar.
 * Devolve `{ ok: true, reservas, avisos }` ou `{ ok: false, erros }` — os dois
 * com HTTP 200: o erro é da configuração em curso, não do pedido.
 */
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { mapeamentoSchema, traduzir as traduzirAmostra } from "@/lib/hotelaria/mapeamento";
import { logger } from "@/lib/logger";

import { abrirPorta, corpoJson, FRASE_DE_FALHA, FRASE_DO_HOTEL_DESCONHECIDO } from "../../../_configuracao";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

interface RouteCtx {
  params: Promise<{ id: string }>;
}

const corpoSchema = z.strictObject({ mapeamento: mapeamentoSchema });

export async function POST(req: NextRequest, ctx: RouteCtx): Promise<Response> {
  const negado = await requireSupportWrite();
  if (negado) return negado;
  const porta = await abrirPorta("manager");
  if (!porta.ok) return porta.response;
  const { admin, orgId, requestId, t } = porta;
  const { id } = await ctx.params;
  if (!z.uuid().safeParse(id).success) return fail("not_found", t(FRASE_DO_HOTEL_DESCONHECIDO), 404, { requestId });

  const corpo = corpoSchema.safeParse(await corpoJson(req));
  if (!corpo.success) {
    return fail("validation_error", t("O tradutor não está no formato esperado."), 422, {
      requestId,
      details: { issues: corpo.error.issues.map((i) => ({ caminho: i.path.join("."), motivo: i.message })) },
    });
  }

  let amostra: unknown;
  try {
    const { data, error } = await admin
      .from("hotelaria_propriedades")
      .select("id, amostra")
      .eq("organization_id", orgId)
      .eq("id", id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) return fail("not_found", t(FRASE_DO_HOTEL_DESCONHECIDO), 404, { requestId });
    amostra = (data as { amostra: unknown }).amostra;
  } catch (erro) {
    logger.error("[hotelaria.previa] leitura falhou", {
      requestId,
      organization_id: orgId,
      propriedade_id: id,
      erro: erro instanceof Error ? erro.message : String(erro),
    });
    return fail("internal_error", t(FRASE_DE_FALHA), 500, { requestId });
  }
  if (amostra === null || amostra === undefined) {
    return fail("hotelaria_no_sample", t("Capture uma reserva de exemplo antes de pré-visualizar."), 409, { requestId });
  }

  return ok(traduzirAmostra(amostra, corpo.data.mapeamento), { requestId });
}
