import type { NextRequest } from "next/server";

import { ok } from "@/lib/api/wrappers";
import { lerAnalise } from "@/lib/trabalhadores/analise/consulta";

import { abrirPorta, idDoCaminho, naoEncontrado, respostaDoErro } from "../_porta";

export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const porta = await abrirPorta();
  if (!porta.ok) return porta.response;
  const id = await idDoCaminho(params);
  if (!id) return naoEncontrado(porta);
  try {
    const analise = await lerAnalise(porta.admin, porta.orgId, porta.userId, id);
    return analise ? ok(analise, { requestId: porta.requestId }) : naoEncontrado(porta);
  } catch (erro) {
    return respostaDoErro(porta, erro);
  }
}
