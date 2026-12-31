import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import { exigirId } from "@/lib/trabalhadores/propostas/comum";
import { detalharLinha } from "@/lib/trabalhadores/propostas/fila";

import { abrirPorta, idDoCaminho, responder } from "../../_porta";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: Request, { params }: Ctx): Promise<Response> {
  const porta = await abrirPorta();
  if (!porta.ok) return porta.response;
  const id = await idDoCaminho(params);
  return responder(porta, async () =>
    detalharLinha(porta.admin, getRequestPool(), porta.orgId, exigirId(id), { userId: porta.autor, role: porta.papel }),
  );
}
