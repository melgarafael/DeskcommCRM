import type { NextRequest } from "next/server";

import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { exigirId } from "@/lib/trabalhadores/propostas/comum";
import { decidirLinha } from "@/lib/trabalhadores/propostas/fila";
import { decidirSchema } from "@/lib/trabalhadores/respostas";

import { abrirPorta, escrever, idDoCaminho, lerCorpo } from "../../../_porta";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** Só pessoa logada decide. */
export async function POST(req: NextRequest, { params }: Ctx): Promise<Response> {
  const negado = await requireSupportWrite();
  if (negado) return negado;
  const porta = await abrirPorta();
  if (!porta.ok) return porta.response;
  const id = await idDoCaminho(params);
  const corpo = await lerCorpo(porta, req, decidirSchema);
  if (!corpo.ok) return corpo.response;
  return escrever(porta, req, { endpoint: "propostas.decidir", corpo: { id, ...corpo.dados } }, async () =>
    decidirLinha(
      porta.admin,
      getRequestPool(),
      { orgId: porta.orgId, requestId: porta.requestId, quem: { userId: porta.autor, role: porta.papel } },
      exigirId(id),
      corpo.dados,
    ),
  );
}
