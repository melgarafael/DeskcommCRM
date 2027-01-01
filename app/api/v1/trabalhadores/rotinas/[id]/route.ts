import type { NextRequest } from "next/server";

import { requireSupportWrite } from "@/lib/impersonate/support";
import { ErroDeTrabalhador } from "@/lib/trabalhadores/modulo";
import { mudarRotinaSchema } from "@/lib/trabalhadores/respostas";
import { excluirRotina, mudarRotina } from "@/lib/trabalhadores/rotinas";

import { abrirPorta, escrever, idDoCaminho, lerCorpo, registrar, responder } from "../../_porta";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(req: NextRequest, { params }: Ctx): Promise<Response> {
  const negado = await requireSupportWrite();
  if (negado) return negado;
  const porta = await abrirPorta();
  if (!porta.ok) return porta.response;
  const id = await idDoCaminho(params);
  if (!id) return responder(porta, () => Promise.reject(new ErroDeTrabalhador("nao_encontrado")));
  const corpo = await lerCorpo(porta, req, mudarRotinaSchema);
  if (!corpo.ok) return corpo.response;
  return escrever(porta, req, { endpoint: "rotinas.mudar", corpo: { id, ...corpo.dados } }, async () => {
    await mudarRotina(porta.admin, porta.orgId, porta.autor, id, corpo.dados);
    registrar(porta, "trabalhadores.routine_updated", "trabalhadores_rotina", id, { campos: Object.keys(corpo.dados) });
    return { id };
  });
}

export async function DELETE(req: NextRequest, { params }: Ctx): Promise<Response> {
  const negado = await requireSupportWrite();
  if (negado) return negado;
  const porta = await abrirPorta();
  if (!porta.ok) return porta.response;
  const id = await idDoCaminho(params);
  if (!id) return responder(porta, () => Promise.reject(new ErroDeTrabalhador("nao_encontrado")));
  return escrever(porta, req, { endpoint: "rotinas.excluir", corpo: { id } }, async () => {
    await excluirRotina(porta.admin, porta.orgId, id);
    registrar(porta, "trabalhadores.routine_deleted", "trabalhadores_rotina", id);
    return { id };
  });
}
