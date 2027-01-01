import type { NextRequest } from "next/server";

import { requireSupportWrite } from "@/lib/impersonate/support";
import { criarRotinaSchema } from "@/lib/trabalhadores/respostas";
import { criarRotina, listarRotinas } from "@/lib/trabalhadores/rotinas";

import { abrirPorta, escrever, lerCorpo, registrar, responder } from "../_porta";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const porta = await abrirPorta();
  if (!porta.ok) return porta.response;
  return responder(porta, () => listarRotinas(porta.admin, porta.orgId));
}

export async function POST(req: NextRequest): Promise<Response> {
  const negado = await requireSupportWrite();
  if (negado) return negado;
  const porta = await abrirPorta();
  if (!porta.ok) return porta.response;
  const corpo = await lerCorpo(porta, req, criarRotinaSchema);
  if (!corpo.ok) return corpo.response;
  return escrever(porta, req, { endpoint: "rotinas.criar", corpo: corpo.dados, status: 201 }, async () => {
    const id = await criarRotina(porta.admin, porta.orgId, porta.autor, corpo.dados);
    registrar(porta, "trabalhadores.routine_created", "trabalhadores_rotina", id, { gatilho: corpo.dados.gatilho.gatilho });
    return { id };
  });
}
