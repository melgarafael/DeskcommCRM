/**
 * ATRIBUIÇÃO DO MÓDULO CONECTADO PARA O AUDIT DA MESMA REQUISIÇÃO (Spec 33, #5306).
 *
 * O módulo conectado escreve por DEZENAS de rotas — cada uma monta a sua própria metadata de
 * audit, e só quatro handlers (`contacts`, `conversations`, `leads`, `messages`) espalhavam
 * `metadataDoModulo`. Nas demais, a escrita do módulo ia para o audit só com
 * `actor_api_token_id` (ou nem isso), sem o módulo e sem a pessoa do JWT de contexto.
 *
 * Corrigir rota por rota seria quarenta arquivos e a próxima rota nasceria sem a atribuição.
 * Aqui a atribuição é registrada UMA vez, no único ponto por onde um módulo entra
 * (`resolveAuthDual`), e colhida pelo escritor de audit. O que cruza a fronteira entre a
 * autenticação e a rota é o `requestId`: ele é gerado na rota, passado a `resolveAuthDual` e
 * repetido em cada `audit(...)` daquela requisição.
 *
 * Regras:
 *  - só entra ator com `type === "module"` (token, slug e pessoa do JWT quando houver);
 *  - a colheita casa `requestId` E `actor_api_token_id` quando o audit informa o token;
 *  - audit de pessoa autenticada sem token nunca recebe a atribuição: a escrita do módulo grava
 *    `actor_user_id` nulo, então quem tem pessoa e não tem token não é o módulo;
 *  - a entrada vale 60 s e o mapa tem teto: uma rota que esqueça de auditar não vaza memória;
 *  - colher não SOBRESCREVE metadata explícita: quem já espalhou `metadataDoModulo` manda.
 */
import type { Actor } from "@/lib/api/handlers/types";

import { metadataDoModulo } from "./ator-modulo";

export interface AtribuicaoDoModulo {
  actorApiTokenId: string;
  module: string;
  personId?: string;
}

const VALIDADE_MS = 60_000;
const TETO_DE_ENTRADAS = 5_000;

const porRequisicao = new Map<string, { valor: AtribuicaoDoModulo; expiraEm: number }>();

function expurgar(agora: number): void {
  for (const [chave, entrada] of porRequisicao) {
    if (entrada.expiraEm <= agora) porRequisicao.delete(chave);
  }
}

/** Chamado por `resolveAuthDual` quando a decisão de área liberou ESCRITA de módulo. */
export function registrarAtribuicaoDoModulo(requestId: string, ator: Actor): void {
  const base = metadataDoModulo(ator);
  if (!base.actor_api_token_id || !base.module) return;
  const agora = Date.now();
  if (porRequisicao.size >= TETO_DE_ENTRADAS) expurgar(agora);
  // Ainda cheio depois do expurgo: prefere perder a atribuição a crescer sem limite.
  if (porRequisicao.size >= TETO_DE_ENTRADAS) return;
  porRequisicao.set(requestId, {
    valor: {
      actorApiTokenId: base.actor_api_token_id,
      module: base.module,
      ...(base.person_id ? { personId: base.person_id } : {}),
    },
    expiraEm: agora + VALIDADE_MS,
  });
}

/**
 * A metadata que o audit deve gravar para esta requisição. `{}` quando não há atribuição, ela
 * venceu, o token do audit não é o mesmo da decisão de área, ou o audit é de uma pessoa
 * autenticada sem token (nunca atribui a outro ator).
 */
export function metadataDaAtribuicaoDoModulo(
  requestId?: string | null,
  actorApiTokenId?: string | null,
  actorUserId?: string | null,
): Record<string, unknown> {
  if (!requestId) return {};
  if (actorUserId && !actorApiTokenId) return {};
  const entrada = porRequisicao.get(requestId);
  if (!entrada) return {};
  if (entrada.expiraEm <= Date.now()) {
    porRequisicao.delete(requestId);
    return {};
  }
  if (actorApiTokenId && actorApiTokenId !== entrada.valor.actorApiTokenId) return {};
  return {
    actor_api_token_id: entrada.valor.actorApiTokenId,
    module: entrada.valor.module,
    ...(entrada.valor.personId ? { person_id: entrada.valor.personId } : {}),
  };
}

/** Só para teste: o mapa é processo-local e não deve vazar entre casos. */
export function esquecerAtribuicoesDoModulo(): void {
  porRequisicao.clear();
}
