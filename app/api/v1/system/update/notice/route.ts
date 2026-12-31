/**
 * GET /api/v1/system/update/notice — o aviso de atualização agendada.
 *
 * Aberto a QUALQUER usuário autenticado, de qualquer organização: a atualização
 * derruba o sistema para todos, e quem está atendendo precisa saber antes. Por isso
 * a resposta é mínima e nunca expõe a versão-alvo, quem agendou nem o motivo de um
 * adiamento — só QUANDO e em que FASE (`agendada` | `em_andamento`).
 *
 * O resultado vem de um memo de 30 s (`avisoDaAtualizacao`), invalidado a cada
 * PUT/DELETE/despacho. `no-store` evita que um intermediário guarde o aviso por
 * cima do memo: cancelar tem de sumir da tela de quem está logado em ~1 minuto.
 */
import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { loadAuthUser } from "@/lib/auth/server";
import { avisoDaAtualizacao, type RespostaDoAviso } from "@/lib/system/agendamento";

export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest): Promise<Response> {
  const user = await loadAuthUser();
  if (!user) return fail("unauthenticated", "Faça login para continuar.", 401);

  const resposta: RespostaDoAviso = { aviso: await avisoDaAtualizacao() };
  return ok(resposta, { headers: { "Cache-Control": "private, no-store" } });
}
