import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { eventosDaTarefa } from "@/lib/trabalhadores/eventos";
import { ErroDeTrabalhador } from "@/lib/trabalhadores/modulo";
import { conferirAlcanceDoToken } from "@/lib/trabalhadores/tarefas";

import { abrirPortaDeTarefas, acessoATarefas, idDoCaminho, lerFiltros, responder } from "../../../_porta";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

const filtrosSchema = z.object({ depois: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0) });

/** Sessão, ou token de integração com o escopo `trabalhadores:missoes`. */
export async function GET(req: NextRequest, { params }: Ctx): Promise<Response> {
  const requestId = randomUUID();
  const authz = await resolveAuthDual(req, acessoATarefas(requestId));
  if (!authz.ok) return authz.response;
  const teto = await tetoDeEscritaDoToken(authz, "trabalhadores_eventos", requestId);
  if (teto) return teto;
  const porta = await abrirPortaDeTarefas(authz, requestId);
  if (!porta.ok) return porta.response;
  const id = await idDoCaminho(params);
  if (!id) return responder(porta, () => Promise.reject(new ErroDeTrabalhador("nao_encontrado")));
  const filtros = lerFiltros(porta, req, filtrosSchema);
  if (!filtros.ok) return filtros.response;
  return responder(porta, async () => {
    if (porta.tokenId) await conferirAlcanceDoToken(porta.admin, porta.orgId, id);
    return eventosDaTarefa(porta.admin, porta.orgId, id, filtros.dados.depois);
  });
}
