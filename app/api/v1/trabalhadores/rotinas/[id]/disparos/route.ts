import type { NextRequest } from "next/server";

import { paginaSchema } from "@/lib/cadencias/paginacao";
import { ErroDeTrabalhador } from "@/lib/trabalhadores/modulo";
import { disparosDaRotina } from "@/lib/trabalhadores/rotinas";

import { abrirPorta, idDoCaminho, lerFiltros, responder, responderPagina } from "../../../_porta";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, { params }: Ctx): Promise<Response> {
  const porta = await abrirPorta();
  if (!porta.ok) return porta.response;
  const id = await idDoCaminho(params);
  if (!id) return responder(porta, () => Promise.reject(new ErroDeTrabalhador("nao_encontrado")));
  const filtros = lerFiltros(porta, req, paginaSchema);
  if (!filtros.ok) return filtros.response;
  const { cursor, limit } = filtros.dados;
  return responderPagina(porta, () => disparosDaRotina(porta.admin, porta.orgId, id, { cursor, limit }));
}
