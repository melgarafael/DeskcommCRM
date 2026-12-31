import type { NextRequest } from "next/server";

import { requireSupportWrite } from "@/lib/impersonate/support";
import { ErroDeTrabalhador } from "@/lib/trabalhadores/modulo";
import { acaoDaTarefaSchema } from "@/lib/trabalhadores/respostas";
import { mudarTarefa } from "@/lib/trabalhadores/tarefas";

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
  const corpo = await lerCorpo(porta, req, acaoDaTarefaSchema);
  if (!corpo.ok) return corpo.response;
  return escrever(porta, req, { endpoint: "tarefas.acoes", corpo: { id, ...corpo.dados } }, async () => {
    const mudou = await mudarTarefa(porta.admin, porta.orgId, porta.autor, id, corpo.dados);
    registrar(porta, "trabalhadores.task_changed", "trabalhadores_tarefa", id, { ...corpo.dados, situacao: mudou.situacao });
    return mudou;
  });
}
