import type { NextRequest } from "next/server";
import { z } from "zod";

import { inicio } from "@/lib/trabalhadores/tarefas-inicio";

import { abrirPorta, lerFiltros, responder } from "../_porta";

export const dynamic = "force-dynamic";

const filtrosSchema = z.object({ desde: z.iso.datetime({ offset: true }).optional() });

export async function GET(req: NextRequest): Promise<Response> {
  const porta = await abrirPorta();
  if (!porta.ok) return porta.response;
  const filtros = lerFiltros(porta, req, filtrosSchema);
  if (!filtros.ok) return filtros.response;
  return responder(porta, () => inicio(porta.admin, porta.orgId, filtros.dados.desde ?? null));
}
