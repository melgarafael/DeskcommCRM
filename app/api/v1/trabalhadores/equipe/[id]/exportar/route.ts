import { exportarTrabalhador } from "@/lib/trabalhadores/equipe";
import { ErroDeTrabalhador } from "@/lib/trabalhadores/modulo";

import { abrirPorta, idDoCaminho, registrar, responder } from "../../../_porta";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: Request, { params }: Ctx): Promise<Response> {
  const porta = await abrirPorta();
  if (!porta.ok) return porta.response;
  const id = await idDoCaminho(params);
  if (!id) return responder(porta, () => Promise.reject(new ErroDeTrabalhador("nao_encontrado")));
  return responder(porta, async () => {
    const arquivo = await exportarTrabalhador(porta.admin, porta.orgId, id);
    registrar(porta, "trabalhadores.worker_exported", "trabalhadores_equipe", id);
    return arquivo;
  });
}
