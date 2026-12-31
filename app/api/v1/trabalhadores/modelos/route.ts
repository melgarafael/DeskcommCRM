import { listarModelos } from "@/lib/trabalhadores/modelos";

import { abrirPorta, responder } from "../_porta";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const porta = await abrirPorta();
  if (!porta.ok) return porta.response;
  return responder(porta, async () => listarModelos(porta.t));
}
