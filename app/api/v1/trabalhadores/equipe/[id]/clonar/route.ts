import type { NextRequest } from "next/server";

import { requireSupportWrite } from "@/lib/impersonate/support";
import { clonarTrabalhador } from "@/lib/trabalhadores/equipe";
import { ErroDeTrabalhador } from "@/lib/trabalhadores/modulo";

import { abrirPorta, escrever, idDoCaminho, registrar, responder } from "../../../_porta";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(req: NextRequest, { params }: Ctx): Promise<Response> {
  const negado = await requireSupportWrite();
  if (negado) return negado;
  const porta = await abrirPorta();
  if (!porta.ok) return porta.response;
  const id = await idDoCaminho(params);
  if (!id) return responder(porta, () => Promise.reject(new ErroDeTrabalhador("nao_encontrado")));
  return escrever(porta, req, { endpoint: "equipe.clonar", corpo: { id }, status: 201 }, async () => {
    const copia = await clonarTrabalhador(porta.admin, porta.orgId, porta.autor, id);
    registrar(porta, "trabalhadores.worker_created", "trabalhadores_equipe", copia, { origem: "copia", de: id });
    return { id: copia };
  });
}
