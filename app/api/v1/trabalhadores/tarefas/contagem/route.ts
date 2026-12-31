import { contarDecisoesPendentes } from "@/lib/trabalhadores/tarefas";

import { abrirPorta, responder } from "../../_porta";

export const dynamic = "force-dynamic";

/** Quantas tarefas esperam uma decisão. A lista é `/tarefas?filtro=minhas_decisoes`. */
export async function GET(): Promise<Response> {
  const porta = await abrirPorta();
  if (!porta.ok) return porta.response;
  return responder(porta, () => contarDecisoesPendentes(porta.orgId));
}
