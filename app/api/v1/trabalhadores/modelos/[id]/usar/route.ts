import type { NextRequest } from "next/server";

import { requireSupportWrite } from "@/lib/impersonate/support";
import { usarModelo } from "@/lib/trabalhadores/modelos";

import { abrirPorta, escrever, registrar } from "../../../_porta";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const negado = await requireSupportWrite();
  if (negado) return negado;
  const porta = await abrirPorta();
  if (!porta.ok) return porta.response;
  // O id do modelo é um nome curto do catálogo, não um UUID.
  const { id: modelo } = await params;
  return escrever(porta, req, { endpoint: "modelos.usar", corpo: { modelo }, status: 201 }, async () => {
    const id = await usarModelo(porta.admin, porta.orgId, porta.autor, modelo, porta.t);
    registrar(porta, "trabalhadores.worker_created", "trabalhadores_equipe", id, { origem: "modelo", modelo });
    return { id };
  });
}
