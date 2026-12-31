import type { NextRequest } from "next/server";

import { requireSupportWrite } from "@/lib/impersonate/support";
import { mudarTrabalhador } from "@/lib/trabalhadores/equipe";
import { ErroDeTrabalhador } from "@/lib/trabalhadores/modulo";
import { mudarTrabalhadorSchema } from "@/lib/trabalhadores/respostas";

import { abrirPorta, escrever, idDoCaminho, lerCorpo, registrar, responder } from "../../_porta";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(req: NextRequest, { params }: Ctx): Promise<Response> {
  const negado = await requireSupportWrite();
  if (negado) return negado;
  const porta = await abrirPorta();
  if (!porta.ok) return porta.response;
  const id = await idDoCaminho(params);
  if (!id) return responder(porta, () => Promise.reject(new ErroDeTrabalhador("nao_encontrado")));
  const corpo = await lerCorpo(porta, req, mudarTrabalhadorSchema);
  if (!corpo.ok) return corpo.response;
  return escrever(porta, req, { endpoint: "equipe.mudar", corpo: { id, ...corpo.dados } }, async () => {
    await mudarTrabalhador(porta.admin, porta.orgId, porta.autor, id, corpo.dados);
    registrar(porta, "trabalhadores.worker_updated", "trabalhadores_equipe", id, { campos: Object.keys(corpo.dados) });
    return { id };
  });
}
