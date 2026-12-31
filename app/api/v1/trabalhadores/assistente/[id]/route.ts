import type { NextRequest } from "next/server";

import { ErroDeTrabalhador } from "@/lib/trabalhadores/modulo";
import { tarefasDoAssistente } from "@/lib/trabalhadores/tarefas";

import { abrirPorta, idDoCaminho, responder } from "../../_porta";

export const dynamic = "force-dynamic";

/** `id` é o da conversa com o Assistente. */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const porta = await abrirPorta();
  if (!porta.ok) return porta.response;
  const id = await idDoCaminho(params);
  if (!id) return responder(porta, () => Promise.reject(new ErroDeTrabalhador("nao_encontrado")));
  return responder(porta, () => tarefasDoAssistente(porta.admin, porta.orgId, porta.autor, id));
}
