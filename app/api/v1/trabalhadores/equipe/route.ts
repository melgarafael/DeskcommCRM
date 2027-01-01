import type { NextRequest } from "next/server";

import { requireSupportWrite } from "@/lib/impersonate/support";
import { criarTrabalhador, listarEquipe } from "@/lib/trabalhadores/equipe";
import { criarTrabalhadorSchema } from "@/lib/trabalhadores/respostas";

import { abrirPorta, escrever, lerCorpo, registrar, responder } from "../_porta";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const porta = await abrirPorta();
  if (!porta.ok) return porta.response;
  return responder(porta, () => listarEquipe(porta.admin, porta.orgId, porta.t));
}

export async function POST(req: NextRequest): Promise<Response> {
  const negado = await requireSupportWrite();
  if (negado) return negado;
  const porta = await abrirPorta();
  if (!porta.ok) return porta.response;
  const corpo = await lerCorpo(porta, req, criarTrabalhadorSchema);
  if (!corpo.ok) return corpo.response;
  return escrever(porta, req, { endpoint: "equipe.criar", corpo: corpo.dados, status: 201 }, async () => {
    const id = await criarTrabalhador(porta.admin, porta.orgId, porta.autor, corpo.dados);
    registrar(porta, "trabalhadores.worker_created", "trabalhadores_equipe", id, { origem: "novo" });
    return { id };
  });
}
