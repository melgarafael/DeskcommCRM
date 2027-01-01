import type { NextRequest } from "next/server";

import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import { paginaSchema } from "@/lib/cadencias/paginacao";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { criarEnsaio, listarEnsaios } from "@/lib/trabalhadores/ensaio/ensaio";
import { criarEnsaioSchema } from "@/lib/trabalhadores/respostas";

import { abrirPorta, escrever, lerCorpo, lerFiltros, responderPagina } from "../_porta";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest): Promise<Response> {
  const porta = await abrirPorta();
  if (!porta.ok) return porta.response;
  const filtros = lerFiltros(porta, req, paginaSchema);
  if (!filtros.ok) return filtros.response;
  const { cursor, limit } = filtros.dados;
  return responderPagina(porta, () => listarEnsaios(porta.admin, getRequestPool(), porta.orgId, { cursor, limite: limit }));
}

/**
 * Pedir de novo o teste da mesma proposta devolve o que já está em andamento. Ele roda no relógio.
 * Testar agente pela tela dele já pede administrador; o caminho daqui não abre uma porta menor.
 */
export async function POST(req: NextRequest): Promise<Response> {
  const negado = await requireSupportWrite();
  if (negado) return negado;
  const porta = await abrirPorta("admin");
  if (!porta.ok) return porta.response;
  const corpo = await lerCorpo(porta, req, criarEnsaioSchema);
  if (!corpo.ok) return corpo.response;
  return escrever(porta, req, { endpoint: "ensaios.criar", corpo: corpo.dados, status: 201 }, () =>
    criarEnsaio(porta.admin, getRequestPool(), { orgId: porta.orgId, autor: porta.autor, requestId: porta.requestId, por: "pessoa" }, corpo.dados),
  );
}
