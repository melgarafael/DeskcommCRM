/**
 * /api/v1/hotelaria/propriedades/[id]/funil — o funil do hotel (decisão 5).
 *
 * GET: o funil atual e as regras ATIVAS de negócio ganho/perdido sem filtro de
 *   funil — a tela as lista ANTES de confirmar, porque com o funil da
 *   hospedagem elas passam a rodar para toda reserva finalizada ou cancelada.
 * POST `{}`: cria (ou reaproveita) o funil "Hospedagem" e liga o hotel a ele.
 * POST `{ funil_id, etapa_por_status }`: liga o hotel a um funil existente
 *   desta empresa; cada status precisa de uma etapa DESTE funil.
 *
 * Os dois POST devolvem `{ funil_id, regras_sem_funil }`. Audita
 * `hotelaria.funnel_created`.
 */
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { audit } from "@/lib/audit";
import { STATUS_CANONICOS } from "@/lib/hotelaria/contrato";
import { criarFunilDeHospedagem, regrasDeGanhoPerdaSemFunil } from "@/lib/hotelaria/funil";
import { logger } from "@/lib/logger";

import { abrirPorta, corpoJson, FRASE_DE_FALHA, FRASE_DO_HOTEL_DESCONHECIDO } from "../../../_configuracao";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

interface RouteCtx {
  params: Promise<{ id: string }>;
}

const etapasCompletas = z.record(z.enum(STATUS_CANONICOS), z.uuid());

const corpoSchema = z.union([
  z.strictObject({}),
  z.strictObject({ funil_id: z.uuid(), etapa_por_status: etapasCompletas }),
]);

async function funilDoHotel(
  admin: Parameters<typeof regrasDeGanhoPerdaSemFunil>[0],
  orgId: string,
  id: string,
): Promise<{ funil_id: string | null } | null> {
  const { data, error } = await admin
    .from("hotelaria_propriedades")
    .select("id, funil_id")
    .eq("organization_id", orgId)
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return (data as { funil_id: string | null } | null) ?? null;
}

export async function GET(_req: NextRequest, ctx: RouteCtx): Promise<Response> {
  const porta = await abrirPorta("manager");
  if (!porta.ok) return porta.response;
  const { admin, orgId, requestId, t } = porta;
  const { id } = await ctx.params;
  if (!z.uuid().safeParse(id).success) return fail("not_found", t(FRASE_DO_HOTEL_DESCONHECIDO), 404, { requestId });
  try {
    const hotel = await funilDoHotel(admin, orgId, id);
    if (!hotel) return fail("not_found", t(FRASE_DO_HOTEL_DESCONHECIDO), 404, { requestId });
    return ok({ funil_id: hotel.funil_id, regras_sem_funil: await regrasDeGanhoPerdaSemFunil(admin, orgId) }, { requestId });
  } catch (erro) {
    logger.error("[hotelaria.funil] leitura falhou", {
      requestId,
      organization_id: orgId,
      propriedade_id: id,
      erro: erro instanceof Error ? erro.message : String(erro),
    });
    return fail("internal_error", t(FRASE_DE_FALHA), 500, { requestId });
  }
}

export async function POST(req: NextRequest, ctx: RouteCtx): Promise<Response> {
  const negado = await requireSupportWrite();
  if (negado) return negado;
  const porta = await abrirPorta("manager");
  if (!porta.ok) return porta.response;
  const { admin, orgId, requestId, t, userId, idioma } = porta;
  const { id } = await ctx.params;
  if (!z.uuid().safeParse(id).success) return fail("not_found", t(FRASE_DO_HOTEL_DESCONHECIDO), 404, { requestId });

  const corpo = corpoSchema.safeParse((await corpoJson(req)) ?? {});
  if (!corpo.success) {
    return fail("validation_error", t("Escolha o funil e uma etapa para cada status da reserva."), 422, { requestId });
  }

  try {
    const hotel = await funilDoHotel(admin, orgId, id);
    if (!hotel) return fail("not_found", t(FRASE_DO_HOTEL_DESCONHECIDO), 404, { requestId });

    let funilId: string;
    let etapaPorStatus: Record<string, string>;
    let criado = false;
    if ("funil_id" in corpo.data) {
      const escolhido = corpo.data;
      const { data: funil, error: erroDoFunil } = await admin
        .from("crm_pipelines")
        .select("id, is_archived")
        .eq("organization_id", orgId)
        .eq("id", escolhido.funil_id)
        .maybeSingle();
      if (erroDoFunil) throw new Error(erroDoFunil.message);
      if (!funil || (funil as { is_archived?: boolean }).is_archived) {
        return fail("validation_error", t("Escolha um funil ativo desta empresa."), 422, { requestId });
      }
      const { data: etapas, error: erroDasEtapas } = await admin
        .from("crm_stages")
        .select("id, is_archived")
        .eq("organization_id", orgId)
        .eq("pipeline_id", escolhido.funil_id);
      if (erroDasEtapas) throw new Error(erroDasEtapas.message);
      const doFunil = new Set(
        ((etapas ?? []) as Array<{ id: string; is_archived?: boolean }>).filter((e) => !e.is_archived).map((e) => e.id),
      );
      const faltando = STATUS_CANONICOS.filter((s) => !doFunil.has(escolhido.etapa_por_status[s] ?? ""));
      if (faltando.length > 0) {
        return fail("validation_error", t("Escolha uma etapa deste funil para cada status da reserva."), 422, {
          requestId,
          details: { status: faltando },
        });
      }
      funilId = escolhido.funil_id;
      etapaPorStatus = escolhido.etapa_por_status;
    } else {
      const funil = await criarFunilDeHospedagem(admin, orgId, idioma);
      funilId = funil.funilId;
      etapaPorStatus = funil.etapaPorStatus;
      criado = funil.criado;
    }

    const { error } = await admin
      .from("hotelaria_propriedades")
      .update({ funil_id: funilId, etapa_por_status: etapaPorStatus, updated_at: new Date().toISOString() })
      .eq("organization_id", orgId)
      .eq("id", id);
    if (error) throw new Error(error.message);

    void audit({
      action: "hotelaria.funnel_created",
      actorUserId: userId,
      organizationId: orgId,
      resourceType: "crm_pipeline",
      resourceId: funilId,
      requestId,
      metadata: { propriedade_id: id, funil_novo: criado },
    });
    return ok({ funil_id: funilId, regras_sem_funil: await regrasDeGanhoPerdaSemFunil(admin, orgId) }, { requestId });
  } catch (erro) {
    logger.error("[hotelaria.funil] gravação falhou", {
      requestId,
      organization_id: orgId,
      propriedade_id: id,
      erro: erro instanceof Error ? erro.message : String(erro),
    });
    return fail("internal_error", t(FRASE_DE_FALHA), 500, { requestId });
  }
}
