/**
 * POST /api/v1/hotelaria/propriedades/[id]/jornada — cria as automações
 * prontas do hotel, DESLIGADAS (`lib/hotelaria/jornada.ts`).
 *
 * Sem número de WhatsApp no hotel: 422 `hotelaria_property_needs_channel` e a
 * tela pede o número antes. Sem link de avaliação: cria as outras e avisa.
 * Idempotente pelo nome. Audita `hotelaria.journey_created` quando criou algo.
 */
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { audit } from "@/lib/audit";
import { AVISO_SEM_LINK_DE_AVALIACAO, criarJornada } from "@/lib/hotelaria/jornada";
import { logger } from "@/lib/logger";

import { abrirPorta, FRASE_DE_FALHA, FRASE_DO_HOTEL_DESCONHECIDO } from "../../../_configuracao";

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

  let r;
  try {
    r = await criarJornada(admin, { orgId, userId }, id);
  } catch (erro) {
    logger.error("[hotelaria.jornada] criação falhou", {
      requestId,
      organization_id: orgId,
      propriedade_id: id,
      erro: erro instanceof Error ? erro.message : String(erro),
    });
    return fail("internal_error", t(FRASE_DE_FALHA), 500, { requestId });
  }
  if (!r.ok) {
    if (r.motivo === "propriedade_desconhecida") {
      return fail("not_found", t(FRASE_DO_HOTEL_DESCONHECIDO), 404, { requestId });
    }
    return fail(
      "hotelaria_property_needs_channel",
      t("Escolha o número de WhatsApp do hotel em Dados antes de criar as automações."),
      422,
      { requestId },
    );
  }

  if (r.criadas > 0) {
    void audit({
      action: "hotelaria.journey_created",
      actorUserId: userId,
      organizationId: orgId,
      resourceType: "hotelaria_propriedade",
      resourceId: id,
      requestId,
      metadata: { criadas: r.criadas, ja_existiam: r.ja_existiam },
    });
  }
  return ok(
    {
      criadas: r.criadas,
      ja_existiam: r.ja_existiam,
      ...(r.sem_link_de_avaliacao ? { aviso: t(AVISO_SEM_LINK_DE_AVALIACAO) } : {}),
    },
    { requestId },
  );
}
