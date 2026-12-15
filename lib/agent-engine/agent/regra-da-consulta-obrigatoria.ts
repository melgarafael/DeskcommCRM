/**
 * A RÉGUA DA CONSULTA OBRIGATÓRIA — a chave por agente (#4358, saída 3).
 *
 * Módulo PURO de propósito: a tela (`BasesDoAgente.tsx`, client component) e o
 * turno (`lib/agent-engine/agent/inbound-turn.ts`) leem a MESMA chave pela MESMA
 * função. A régua não pode morar em `consulta-obrigatoria.ts` porque aquele
 * arquivo importa `search-knowledge` (embedding/provedor) e levaria o servidor
 * inteiro para o bundle do cliente.
 *
 * ─── O defeito que isto fecha ───────────────────────────────────────────────
 *
 * A busca da base é a ferramenta `search_knowledge`, e quem decide chamá-la é o
 * MODELO, a cada mensagem: não há `toolChoice` em lugar nenhum do harness. Quem
 * lê a tela do agente e marca o material espera que a resposta SAIA do material;
 * quando o modelo acha que sabe, ele responde de memória, e o acervo inteiro fica
 * decorativo. As saídas 1 e 2 da issue foram entregues no #4414 (texto honesto e
 * seletor do modo de leitura). Esta é a 3: uma chave POR AGENTE que obriga a
 * consulta antes de responder.
 */

import type { PlanoDeConhecimentoDoTurno } from './modo-de-conhecimento';

/** O nome da chave em `ai_agents.config` — a tela grava aqui e o turno lê daqui. */
export const CHAVE_DA_CONSULTA_OBRIGATORIA = 'consultar_base_sempre';

/**
 * Lê `ai_agents.config.consultar_base_sempre` com a direção segura: só o literal
 * `true` liga. Config ausente, `"sim"`, `1` ou qualquer outra coisa mantém o
 * comportamento de hoje — a opção não se liga por acidente.
 */
export function lerConsultaObrigatoria(config: unknown): boolean {
  if (config === null || typeof config !== 'object') return false;
  return (config as Record<string, unknown>)[CHAVE_DA_CONSULTA_OBRIGATORIA] === true;
}

/**
 * A decisão do turno: a chave precisa estar ligada E o plano do turno precisa
 * montar a busca. No `leitura_direta` (`montaBusca: false`) não há o que forçar —
 * o índice já entra em todo turno e a busca nem é montada.
 */
export function deveConsultarAntesDeResponder(entrada: {
  config: unknown;
  plano: Pick<PlanoDeConhecimentoDoTurno, 'montaBusca'>;
}): boolean {
  if (!lerConsultaObrigatoria(entrada.config)) return false;
  return entrada.plano.montaBusca;
}
