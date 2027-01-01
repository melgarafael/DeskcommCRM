import { requireSupportWrite } from "@/lib/impersonate/support";
import { ErroDeTrabalhador } from "@/lib/trabalhadores/modulo";
import { simularRotina } from "@/lib/trabalhadores/rotinas";

import { abrirPorta, idDoCaminho, responder } from "../../../_porta";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** Só lê: não cria tarefa nem disparo. */
export async function POST(_req: Request, { params }: Ctx): Promise<Response> {
  const negado = await requireSupportWrite();
  if (negado) return negado;
  const porta = await abrirPorta();
  if (!porta.ok) return porta.response;
  const id = await idDoCaminho(params);
  if (!id) return responder(porta, () => Promise.reject(new ErroDeTrabalhador("nao_encontrado")));
  return responder(porta, () => simularRotina(porta.admin, porta.orgId, id));
}
