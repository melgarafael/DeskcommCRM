/**
 * /api/v1/hotelaria/propriedades/[id] — um hotel. T6 de
 * docs/superpowers/plans/2026-12-03-hotelaria.md.
 *
 * GET: os dados, a URL da entrada, o tradutor, a amostra capturada (se houver)
 *   e os 20 últimos recebimentos. NUNCA o segredo, nem cifrado.
 * PATCH: os dados da aba Dados e/ou o tradutor. Salvar o tradutor APAGA a
 *   amostra e desliga a captura (a amostra pode trazer um hóspede: minimiza
 *   dado pessoal em repouso) e audita `hotelaria.mapping_saved`.
 */
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { audit } from "@/lib/audit";
import { mapeamentoSchema } from "@/lib/hotelaria/mapeamento";
import { logger } from "@/lib/logger";

import {
  abrirPorta,
  caminhoDaEntrada,
  COLUNAS_DO_DETALHE,
  corpoJson,
  editarHotelSchema,
  estadoDaConexao,
  FRASE_DE_FALHA,
  FRASE_DO_HOTEL_DESCONHECIDO,
  FRASE_DO_NUMERO_DE_FORA,
  numeroDaOrganizacao,
  paraATela,
} from "../../_configuracao";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

interface RouteCtx {
  params: Promise<{ id: string }>;
}

const LIMITE_DE_RECEBIMENTOS = 20;

export async function GET(_req: NextRequest, ctx: RouteCtx): Promise<Response> {
  const porta = await abrirPorta("manager");
  if (!porta.ok) return porta.response;
  const { admin, orgId, requestId, t } = porta;
  const { id } = await ctx.params;
  if (!z.uuid().safeParse(id).success) return fail("not_found", t(FRASE_DO_HOTEL_DESCONHECIDO), 404, { requestId });

  try {
    const { data, error } = await admin
      .from("hotelaria_propriedades")
      .select(COLUNAS_DO_DETALHE)
      .eq("organization_id", orgId)
      .eq("id", id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) return fail("not_found", t(FRASE_DO_HOTEL_DESCONHECIDO), 404, { requestId });
    const propriedade = data as unknown as Record<string, unknown> & { path_token: string };

    const { data: recebimentos, error: erroDosRecebimentos } = await admin
      .from("hotelaria_recebimentos")
      .select("id, recebido_em, origem, estado, erro, external_id")
      .eq("organization_id", orgId)
      .eq("propriedade_id", id)
      .order("recebido_em", { ascending: false })
      .limit(LIMITE_DE_RECEBIMENTOS);
    if (erroDosRecebimentos) throw new Error(erroDosRecebimentos.message);

    return ok(
      {
        ...paraATela(propriedade),
        estado_da_conexao: estadoDaConexao(propriedade),
        caminho_da_entrada: caminhoDaEntrada(propriedade.path_token),
        recebimentos: recebimentos ?? [],
      },
      { requestId },
    );
  } catch (erro) {
    logger.error("[hotelaria.propriedade] leitura falhou", {
      requestId,
      organization_id: orgId,
      propriedade_id: id,
      erro: erro instanceof Error ? erro.message : String(erro),
    });
    return fail("internal_error", t(FRASE_DE_FALHA), 500, { requestId });
  }
}

export async function PATCH(req: NextRequest, ctx: RouteCtx): Promise<Response> {
  const negado = await requireSupportWrite();
  if (negado) return negado;
  const porta = await abrirPorta("manager");
  if (!porta.ok) return porta.response;
  const { admin, orgId, requestId, t, userId } = porta;
  const { id } = await ctx.params;
  if (!z.uuid().safeParse(id).success) return fail("not_found", t(FRASE_DO_HOTEL_DESCONHECIDO), 404, { requestId });

  const corpo = editarHotelSchema.safeParse(await corpoJson(req));
  if (!corpo.success) {
    return fail("validation_error", t("Confira os dados do hotel."), 422, {
      requestId,
      details: { fieldErrors: z.flattenError(corpo.error).fieldErrors },
    });
  }
  const { mapeamento: mapeamentoBruto, ...dados } = corpo.data;

  const patch: Record<string, unknown> = { ...dados, updated_at: new Date().toISOString() };
  const salvaTradutor = mapeamentoBruto !== undefined;
  if (salvaTradutor) {
    const mapeamento = mapeamentoSchema.safeParse(mapeamentoBruto);
    if (!mapeamento.success) {
      return fail("validation_error", t("O tradutor não está no formato esperado."), 422, {
        requestId,
        details: { issues: mapeamento.error.issues.map((i) => ({ caminho: i.path.join("."), motivo: i.message })) },
      });
    }
    patch.mapeamento = mapeamento.data;
    patch.amostra = null;
    patch.amostra_em = null;
    patch.capturando_amostra = false;
  }

  try {
    if (dados.channel_session_id && !(await numeroDaOrganizacao(admin, orgId, dados.channel_session_id))) {
      return fail("validation_error", t(FRASE_DO_NUMERO_DE_FORA), 422, { requestId });
    }
    const { data, error } = await admin
      .from("hotelaria_propriedades")
      .update(patch)
      .eq("organization_id", orgId)
      .eq("id", id)
      .select("id");
    if (error) throw new Error(error.message);
    if (!data || (data as unknown[]).length === 0) {
      return fail("not_found", t(FRASE_DO_HOTEL_DESCONHECIDO), 404, { requestId });
    }
  } catch (erro) {
    logger.error("[hotelaria.propriedade] gravação falhou", {
      requestId,
      organization_id: orgId,
      propriedade_id: id,
      erro: erro instanceof Error ? erro.message : String(erro),
    });
    return fail("internal_error", t(FRASE_DE_FALHA), 500, { requestId });
  }

  const camposDosDados = Object.keys(dados);
  if (camposDosDados.length > 0) {
    void audit({
      action: "hotelaria.property_updated",
      actorUserId: userId,
      organizationId: orgId,
      resourceType: "hotelaria_propriedade",
      resourceId: id,
      requestId,
      // Os NOMES dos campos, nunca os valores.
      metadata: { campos: camposDosDados },
    });
  }
  if (salvaTradutor) {
    void audit({
      action: "hotelaria.mapping_saved",
      actorUserId: userId,
      organizationId: orgId,
      resourceType: "hotelaria_propriedade",
      resourceId: id,
      requestId,
      metadata: { campos_mapeados: Object.keys((patch.mapeamento as { campos?: object }).campos ?? {}) },
    });
  }
  return ok({ id, salvo: true }, { requestId });
}
