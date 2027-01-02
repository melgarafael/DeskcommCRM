import type { NextRequest } from "next/server";

import { requireSupportWrite } from "@/lib/impersonate/support";
import { comentar } from "@/lib/trabalhadores/comentarios";
import { ErroDeTrabalhador } from "@/lib/trabalhadores/modulo";
import { comentarSchema } from "@/lib/trabalhadores/respostas";

import { abrirPorta, escrever, idDoCaminho, lerCorpo, registrar, responder } from "../../../_porta";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(req: NextRequest, { params }: Ctx): Promise<Response> {
  const negado = await requireSupportWrite();
  if (negado) return negado;
  const porta = await abrirPorta();
  if (!porta.ok) return porta.response;
  const id = await idDoCaminho(params);
  if (!id) return responder(porta, () => Promise.reject(new ErroDeTrabalhador("nao_encontrado")));
  const corpo = await lerCorpo(porta, req, comentarSchema);
  if (!corpo.ok) return corpo.response;
  return escrever(porta, req, { endpoint: "tarefas.comentar", corpo: { id, ...corpo.dados }, status: 201 }, async () => {
    const comentario = await comentar(porta.admin, porta.orgId, porta.autor, id, corpo.dados);
    registrar(porta, "trabalhadores.task_commented", "trabalhadores_tarefa", id, { tipo: corpo.dados.tipo });
    return { id: comentario };
  });
}
