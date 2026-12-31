import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import { verEnsaio } from "@/lib/trabalhadores/ensaio/ensaio";
import { exigirId } from "@/lib/trabalhadores/propostas/comum";

import { abrirPorta, idDoCaminho, responder } from "../../_porta";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: Request, { params }: Ctx): Promise<Response> {
  const porta = await abrirPorta();
  if (!porta.ok) return porta.response;
  const id = await idDoCaminho(params);
  return responder(porta, async () => verEnsaio(porta.admin, getRequestPool(), porta.orgId, exigirId(id), "pessoa"));
}
