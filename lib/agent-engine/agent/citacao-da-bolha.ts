/**
 * A BOLHA CITADA — a metade do AGENTE da #2474.
 *
 * O ingest já grava `messages.reply_to_message_id` (PR #2485) e a tela já desenha o
 * fio (`components/inbox/ChatThread.tsx`). O TURNO, porém, lia só o corpo de cada
 * linha: quando a cliente respondeu "esse" citando a bolha "Hoje, 15:30", o modelo
 * recebeu um "esse" solto e escolheu o horário errado — no momento da decisão de
 * compra.
 *
 * Módulo FOLHA de propósito: o contexto (edge/crm/get-lead-context), a régua do
 * pedido de áudio, o sinal do matcher e o turno o importam, e nenhum deles arrasta
 * o banco para dentro de uma função pura.
 *
 * Regras (as mesmas do resto do contexto):
 *   - só a bolha citada, nunca a thread;
 *   - truncada por TAMANHO, não por token, como o corte de corpo que já existe;
 *   - texto citado é dado de fora: vai escapado com `JSON.stringify`, então aspas e
 *     quebras de linha nele não abrem campo novo no payload do modelo;
 *   - sem citação o corpo volta BYTE A BYTE igual ao de hoje.
 */

/** O prefixo da linha — o mesmo vocabulário do cabeçalho desta issue. */
export const MARCADOR_DA_CITACAO = '[respondeu a esta mensagem: ';

/** Teto do texto citado — uma bolha de horário/endereço cabe; um laudo não. */
export const LIMITE_DA_CITACAO = 240;

/**
 * O texto da bolha citada em UMA linha e cortado por tamanho. `null` quando não há
 * o que citar (corpo vazio, mídia sem derivado) — aí a linha fica como hoje.
 */
export function textoDaCitacao(corpo: string | null | undefined): string | null {
  const limpo = (corpo ?? '').replace(/\s+/g, ' ').trim();
  if (limpo === '') return null;
  return limpo.length > LIMITE_DA_CITACAO ? `${limpo.slice(0, LIMITE_DA_CITACAO).trimEnd()}…` : limpo;
}

/**
 * O corpo da linha COM a citação na frente — é isto que o MODELO lê. Sem citação
 * (ou com citada vazia) devolve o corpo recebido sem tocar em um byte.
 */
export function corpoComACitacao(corpo: string, citada: string | null | undefined): string {
  const texto = textoDaCitacao(citada);
  if (texto === null) return corpo;
  return `${MARCADOR_DA_CITACAO}${JSON.stringify(texto)}]\n${corpo}`;
}

/**
 * O corpo SEM o bloco de citação — o que a PESSOA escreveu, nada que o sistema
 * compôs em volta. Quem compara corpo com texto do transporte (a mensagem corrente
 * do job, a régua do pedido de áudio, o sinal do matcher) passa por aqui; quem
 * MOSTRA ao modelo usa `corpoComACitacao`.
 */
export function semACitacao(body: string): string {
  if (!body.startsWith(MARCADOR_DA_CITACAO)) return body;
  const fim = body.indexOf(']\n');
  return fim === -1 ? body : body.slice(fim + 2);
}
