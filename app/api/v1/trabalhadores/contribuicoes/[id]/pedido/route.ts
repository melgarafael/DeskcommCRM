import type { NextRequest } from "next/server";

import { gerarPedido } from "@/lib/trabalhadores/contribuidor";

import { abrirPorta, idDoCaminho, naoEncontrado, responder, type ComId } from "../../../_porta";

export const dynamic = "force-dynamic";

/** O arquivo que a pessoa leva ao servidor: `{ nome, conteudo }`. Só administrador. */
export async function GET(_req: NextRequest, { params }: ComId): Promise<Response> {
  const porta = await abrirPorta("admin");
  if (!porta.ok) return porta.response;
  const id = await idDoCaminho(params);
  if (!id) return naoEncontrado(porta);
  return responder(porta, () => gerarPedido(porta.admin, porta.orgId, id));
}
