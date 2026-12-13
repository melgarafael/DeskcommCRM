/**
 * GET /api/v1/painel-comercial/roleta/lead/[id] — este lead é de alguma fila?
 *
 * Quem pergunta é o botão "Atribuir corretor" do card: ele só aparece quando a
 * capacidade está ligada, o papel alcança o mínimo do painel e o lead é de um
 * empreendimento coberto por uma fila. Capacidade desligada = 404 (o botão
 * some); sem fila = `{ fila: null }`.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { portaDaAplicacao } from "@/lib/db";
import { portaDaRota } from "@/lib/painel-comercial/porta";
import { filaDoLeadNoBanco } from "@/lib/painel-comercial/roleta-servidor";

export const dynamic = "force-dynamic";

interface RouteCtx {
  params: Promise<{ id: string }>;
}

export async function GET(_req: NextRequest, ctx: RouteCtx): Promise<Response> {
  const requestId = randomUUID();
  const porta = await portaDaRota(requestId);
  if (!porta.ok) return porta.response;

  const { id } = await ctx.params;
  if (!z.guid().safeParse(id).success) {
    return fail("validation_failed", porta.t("Corpo inválido."), 422, { requestId });
  }
  const fila = await filaDoLeadNoBanco(portaDaAplicacao(), porta.org.orgId, id, porta.config);
  return ok({ fila }, { requestId });
}
