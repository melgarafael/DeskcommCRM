import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { ErroDeTrabalhador } from "@/lib/trabalhadores/modulo";
import { conferirAlcanceDoToken, detalheDaTarefa } from "@/lib/trabalhadores/tarefas";

import { abrirPortaDeTarefas, acessoATarefas, idDoCaminho, responder } from "../../_porta";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** Sessão, ou token de integração com o escopo `trabalhadores:missoes`. */
export async function GET(req: NextRequest, { params }: Ctx): Promise<Response> {
  const requestId = randomUUID();
  const authz = await resolveAuthDual(req, acessoATarefas(requestId));
  if (!authz.ok) return authz.response;
  const teto = await tetoDeEscritaDoToken(authz, "trabalhadores_leitura", requestId);
  if (teto) return teto;
  const porta = await abrirPortaDeTarefas(authz, requestId);
  if (!porta.ok) return porta.response;
  const id = await idDoCaminho(params);
  if (!id) return responder(porta, () => Promise.reject(new ErroDeTrabalhador("nao_encontrado")));
  return responder(porta, async () => {
    if (porta.tokenId) await conferirAlcanceDoToken(porta.admin, porta.orgId, id);
    return detalheDaTarefa(porta.admin, porta.orgId, id, { papelDeAdmin: porta.papel === "admin", porToken: porta.tokenId !== null, pessoa: porta.autor });
  });
}
