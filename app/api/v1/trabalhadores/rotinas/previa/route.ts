import type { NextRequest } from "next/server";

import { requireSupportWrite } from "@/lib/impersonate/support";
import { gatilhoSchema } from "@/lib/trabalhadores/respostas";
import { preverRotina } from "@/lib/trabalhadores/rotinas";

import { abrirPorta, lerCorpo, responder } from "../../_porta";

export const dynamic = "force-dynamic";

/** Só calcula: não grava nada. */
export async function POST(req: NextRequest): Promise<Response> {
  const negado = await requireSupportWrite();
  if (negado) return negado;
  const porta = await abrirPorta();
  if (!porta.ok) return porta.response;
  const corpo = await lerCorpo(porta, req, gatilhoSchema);
  if (!corpo.ok) return corpo.response;
  return responder(porta, () => preverRotina(porta.admin, porta.orgId, corpo.dados));
}
