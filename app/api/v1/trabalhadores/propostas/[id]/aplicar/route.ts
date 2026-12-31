import type { NextRequest } from "next/server";

import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { aplicarProposta } from "@/lib/trabalhadores/propostas/aplicar";
import { exigirId } from "@/lib/trabalhadores/propostas/comum";

import { abrirPorta, escrever, idDoCaminho } from "../../../_porta";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

type Ctx = { params: Promise<{ id: string }> };

/** Aplica até 25 itens do que já foi aprovado; o resto segue no relógio. Repetir não repete efeito. */
export async function POST(req: NextRequest, { params }: Ctx): Promise<Response> {
  const negado = await requireSupportWrite();
  if (negado) return negado;
  const porta = await abrirPorta();
  if (!porta.ok) return porta.response;
  const id = await idDoCaminho(params);
  return escrever(porta, req, { endpoint: "propostas.aplicar", corpo: { id } }, async () =>
    aplicarProposta(porta.admin, getRequestPool(), { orgId: porta.orgId, propostaId: exigirId(id), requestId: porta.requestId }),
  );
}
