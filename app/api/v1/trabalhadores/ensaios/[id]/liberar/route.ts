import type { NextRequest } from "next/server";

import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { liberarCaso } from "@/lib/trabalhadores/ensaio/ensaio";
import { exigirId } from "@/lib/trabalhadores/propostas/comum";
import { liberarCasoSchema } from "@/lib/trabalhadores/respostas";

import { abrirPorta, escrever, idDoCaminho, lerCorpo } from "../../../_porta";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** Aceitar que uma pergunta piorou destrava a aprovação: pede o mesmo papel que aprova mudança de agente. */
export async function POST(req: NextRequest, { params }: Ctx): Promise<Response> {
  const negado = await requireSupportWrite();
  if (negado) return negado;
  const porta = await abrirPorta("admin");
  if (!porta.ok) return porta.response;
  const id = await idDoCaminho(params);
  const corpo = await lerCorpo(porta, req, liberarCasoSchema);
  if (!corpo.ok) return corpo.response;
  return escrever(porta, req, { endpoint: "ensaios.liberar", corpo: { id, ...corpo.dados } }, async () =>
    liberarCaso(getRequestPool(), { orgId: porta.orgId, autor: porta.autor, requestId: porta.requestId }, exigirId(id), corpo.dados),
  );
}
