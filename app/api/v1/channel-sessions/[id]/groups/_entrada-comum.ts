/**
 * Erros e schemas comuns das rotas de entrada em grupo (#6346). O portão de
 * autenticação fica em cada `route.ts` (DOIS PORTÕES, UM CORPO — Spec 33, R3)
 * porque as cercas vivas leem `resolveAuthDual(` no próprio arquivo da rota.
 */
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail } from "@/lib/api/wrappers";
import { EntradaDeGrupoError, type CodigoDeEntrada } from "@/lib/grupos/entrada";
import { logger } from "@/lib/logger";

export const idDaSessaoSchema = z.string().uuid();
export const groupChatIdSchema = z.string().regex(/^[\d-]+@g\.us$/);

const STATUS: Record<CodigoDeEntrada, number> = {
  sessao_nao_encontrada: 404,
  canal_sem_controle_de_entrada: 409,
  // #6346 (decisão B) — o interruptor por NÚMERO está desligado: a chave de
  // API não fala com o WhatsApp até um Gerente ligar o controle em
  // Conexões › Grupos. 403 é "não permitido neste número", não "não existe".
  controle_de_entrada_por_api_desligado: 403,
  // 409 e não 404: o pedido não é "recurso inexistente", é uma decisão que NÃO
  // foi tomada porque faltou confirmação — a pessoa precisa olhar a fila.
  pedido_nao_encontrado: 409,
  pedido_ambiguo: 409,
  participante_nao_confirmado: 409,
  participante_ambiguo: 409,
  aprovacao_nao_confirmada: 502,
  decisao_nao_confirmada: 502,
};

const MENSAGENS: Record<CodigoDeEntrada, string> = {
  sessao_nao_encontrada: "Sessão do canal não encontrada.",
  canal_sem_controle_de_entrada: "Este canal não tem controle de entrada em grupos.",
  controle_de_entrada_por_api_desligado:
    "O controle de entrada por API está desligado neste número. Um gerente pode ligar em Conexões › Grupos.",
  pedido_nao_encontrado:
    "Nenhum pedido pendente confere com este número neste grupo. Nada foi recusado e os pedidos seguem pendentes.",
  pedido_ambiguo:
    "Mais de um pedido pendente confere com este número. Nada foi aprovado nem recusado; confira na tela.",
  participante_nao_confirmado:
    "Não foi possível confirmar este número entre os participantes do grupo. Ninguém foi removido.",
  participante_ambiguo:
    "Mais de um participante confere com este número. Ninguém foi removido; confira na tela.",
  aprovacao_nao_confirmada:
    "O WhatsApp não confirmou a alteração da aprovação de entrada. Confira o estado do grupo antes de tentar de novo.",
  decisao_nao_confirmada: "O WhatsApp não confirmou a decisão do pedido. Confira a fila antes de tentar de novo.",
};

export function falhaDeEntrada(err: unknown, requestId: string): Response {
  if (err instanceof EntradaDeGrupoError) {
    return fail(err.code, MENSAGENS[err.code], STATUS[err.code], { requestId });
  }
  logger.warn("grupos: controle de entrada não respondeu", {
    requestId,
    causa: err instanceof Error ? err.message : String(err),
  });
  return fail(
    "channel_unavailable",
    "O WhatsApp deste número não respondeu. Confira se ele está conectado e tente de novo.",
    502,
    { requestId },
  );
}

export function corpoJsonInvalido(requestId: string): Response {
  return fail("validation_error", "dados inválidos", 400, { requestId });
}

export function idInvalido(requestId: string): Response {
  return fail("validation_error", "id inválido", 400, { requestId });
}

export function lerJson(req: NextRequest): Promise<unknown> {
  return req.json().catch(() => null);
}
