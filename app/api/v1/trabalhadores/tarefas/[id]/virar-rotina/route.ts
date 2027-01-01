import type { NextRequest } from "next/server";

import { requireSupportWrite } from "@/lib/impersonate/support";
import { ErroDeTrabalhador } from "@/lib/trabalhadores/modulo";
import { virarRotinaSchema } from "@/lib/trabalhadores/respostas";
import { virarRotina } from "@/lib/trabalhadores/rotinas";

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
  const corpo = await lerCorpo(porta, req, virarRotinaSchema);
  if (!corpo.ok) return corpo.response;
  return escrever(porta, req, { endpoint: "tarefas.virar_rotina", corpo: { id, ...corpo.dados }, status: 201 }, async () => {
    const rotina = await virarRotina(porta.admin, porta.orgId, porta.autor, id, corpo.dados);
    registrar(porta, "trabalhadores.routine_created", "trabalhadores_rotina", rotina, { tarefa_id: id });
    return { id: rotina };
  });
}
