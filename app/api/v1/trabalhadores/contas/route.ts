import type { NextRequest } from "next/server";
import { z } from "zod";

import { requireSupportWrite } from "@/lib/impersonate/support";
import { conectarConta, contasEExecutor, desconectarConta } from "@/lib/trabalhadores/contas";
import { conectarContaSchema } from "@/lib/trabalhadores/respostas";

import { abrirPorta, escrever, lerCorpo, lerFiltros, registrar, responder } from "../_porta";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const porta = await abrirPorta();
  if (!porta.ok) return porta.response;
  return responder(porta, () => contasEExecutor(porta.admin, porta.orgId, porta.autor, porta.papel === "admin"));
}

export async function POST(req: NextRequest): Promise<Response> {
  const negado = await requireSupportWrite();
  if (negado) return negado;
  const porta = await abrirPorta();
  if (!porta.ok) return porta.response;
  const corpo = await lerCorpo(porta, req, conectarContaSchema);
  if (!corpo.ok) return corpo.response;
  return escrever(porta, req, { endpoint: "contas.conectar", corpo: corpo.dados, status: 201 }, async () => {
    const id = await conectarConta(porta.admin, porta.orgId, porta.autor, corpo.dados, porta.requestId);
    const { programa, modalidade } = corpo.dados;
    registrar(porta, "trabalhadores.account_connected", "trabalhadores_conta", id, { programa, modalidade });
    return { id };
  });
}

export async function DELETE(req: NextRequest): Promise<Response> {
  const negado = await requireSupportWrite();
  if (negado) return negado;
  const porta = await abrirPorta();
  if (!porta.ok) return porta.response;
  const filtros = lerFiltros(porta, req, z.object({ id: z.uuid() }));
  if (!filtros.ok) return filtros.response;
  const { id } = filtros.dados;
  return escrever(porta, req, { endpoint: "contas.desconectar", corpo: { id } }, async () => {
    const saiu = await desconectarConta(porta.admin, porta.orgId, { id: porta.autor, administra: porta.papel === "admin" }, id);
    registrar(porta, "trabalhadores.account_disconnected", "trabalhadores_conta", id, saiu);
    return { id };
  });
}
