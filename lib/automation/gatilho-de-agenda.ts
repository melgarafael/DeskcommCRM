/**
 * A JANELA DE RELÓGIO do gatilho de tempo: "toda sexta às 18h" (#4595, saída 2).
 *
 * ═══ O QUE FALTAVA ═══
 *
 * Os dois gatilhos de tempo (#1540 — "N dias sem mensagem" e "N dias na mesma
 * etapa") medem uma ESPERA, e quem transforma a espera em acontecimento é a
 * varredura `cron/lead-time-triggers`, que roda de hora em hora. Até aqui a
 * regra não escolhia QUANDO ser avaliada: a primeira rodada depois de cumprido
 * o prazo disparava, fosse 3h da manhã de domingo ou meio-dia de terça. Não
 * havia como pedir "me avise só na sexta às 18h" — o dia da semana e a hora não
 * eram representáveis em `trigger_config`.
 *
 * ═══ O VOCABULÁRIO É O DA RECORRÊNCIA DE TAREFAS ═══
 *
 * `dias` usa a MESMA régua de `RegraDeRecorrencia` (`lib/tarefas/recorrencia.ts`):
 * dia da semana LOCAL da organização, domingo = 0, e `hora` de PAREDE, 0–23. Não
 * é um segundo vocabulário: quem já montou "toda segunda às 9h" numa tarefa lê
 * a mesma frase aqui. A conversão de hora de parede em instante continua sendo
 * uma só, a de `lib/agenda/fuso.ts` — este módulo NÃO converte nada.
 *
 * ═══ OS TRÊS MODOS, E POR QUE O ANTIGO NÃO MUDA ═══
 *
 *  • `agenda` AUSENTE — o comportamento de sempre: a varredura avalia a regra
 *    em qualquer dia e hora. É o que toda regra gravada antes desta chave tem, e
 *    nenhuma delas pode mudar de desfecho por causa desta feature.
 *  • `{ hora }` (ou `dias: []`) — "todo dia nessa hora". O modo diário.
 *  • `{ dias: [5], hora: 18 }` — "só na sexta, às 18h".
 *
 * Lista vazia ser "todo dia" (e não "nenhum dia") é deliberado: uma agenda que
 * não escolhesse dia nenhum nunca dispararia, e o desfecho seria o pior possível
 * — a regra salva, o operador esperando, e nada acontecendo sem erro.
 *
 * ═══ ESTE MÓDULO É PURO ═══
 *
 * Não importa fuso, banco, env nem relógio: recebe a PAREDE já lida (ano, mês,
 * dia, hora) e responde sim/não. É o que permite o editor de regras — que roda
 * no NAVEGADOR — validar a expressão antes de mandá-la, sem arrastar
 * `Intl`/banco para o bundle do cliente. Quem converte instante em parede é
 * `eHoraDoDisparoDaAgenda`, em `lib/automation/cron-de-data.ts`, que é a ÚNICA
 * função do produto que decide "é hora de disparar agora?".
 */

/**
 * Domingo = 0, a mesma régua de `lib/tarefas/recorrencia.ts` e do `dow` da
 * jornada. A ordem é a do calendário brasileiro (semana começando no domingo),
 * e não a ISO (segunda = 1) — trocar a régua aqui faria "sexta" virar sábado em
 * silêncio, que é o defeito mais caro possível num gatilho de relógio.
 */
export const DIAS_DA_SEMANA = [0, 1, 2, 3, 4, 5, 6] as const;

/** A hora de parede aceita: hora cheia, 0–23. */
export const HORA_MIN = 0;
export const HORA_MAX = 23;

/**
 * A frase da recusa — a MESMA na porta da API (422) e no editor.
 *
 * Diz o que a pessoa precisa fazer, e não o que o parser não gostou: "dia fora
 * de 0–6" não é informação útil para quem está montando uma automação.
 */
export const MENSAGEM_DA_AGENDA_INVALIDA =
  "Escolha dias da semana válidos (domingo a sábado) e uma hora cheia, de 0 a 23. Deixe a hora vazia para o aviso sair em qualquer dia e hora.";

/** A agenda como fica gravada em `automation_rules.trigger_config.agenda`. */
export interface AgendaDoGatilho {
  /** Dias da semana LOCAIS (domingo = 0). Vazio = todo dia. */
  dias: number[];
  /** Hora de PAREDE da organização, 0–23. */
  hora: number;
}

/**
 * O resultado da leitura — três estados, e não `AgendaDoGatilho | null`, porque
 * "não pediu agenda" e "pediu uma agenda torta" têm desfechos OPOSTOS: a
 * primeira mantém a regra valendo como sempre valeu, a segunda derruba só
 * aquela regra (a varredura roda para todas as organizações, e uma linha torta
 * não pode nem derrubar as irmãs nem virar "todos os dias" calada).
 */
export type LeituraDaAgenda =
  { estado: "ausente" } | { estado: "invalida" } | { estado: "ok"; agenda: AgendaDoGatilho };

function inteiroNoIntervalo(valor: unknown, min: number, max: number): number | null {
  return typeof valor === "number" && Number.isInteger(valor) && valor >= min && valor <= max
    ? valor
    : null;
}

/**
 * Lê a agenda do `trigger_config` (ou da tela).
 *
 * Estrita de propósito: dia repetido é normalizado (a tela alterna botões), mas
 * dia fora de 0–6, hora quebrada ou lista que não é lista são RECUSA — e não
 * filtro silencioso. `normalizarRegra` (recorrência) pode ser tolerante porque
 * lá a linha torta só afeta a série de quem a escreveu; aqui a agenda decide se
 * uma automação dispara para a organização inteira, e "sexta" virando "todos os
 * dias" por causa de um `7` é o tipo de erro que ninguém percebe até o cliente
 * receber a mensagem no domingo.
 */
export function agendaDoGatilho(bruto: unknown): AgendaDoGatilho | null {
  if (!bruto || typeof bruto !== "object" || Array.isArray(bruto)) return null;
  const objeto = bruto as Record<string, unknown>;

  const hora = inteiroNoIntervalo(objeto.hora, HORA_MIN, HORA_MAX);
  if (hora === null) return null;

  // Sem `dias` = todo dia (modo diário). Lista vazia vale o mesmo.
  const lista = objeto.dias === undefined || objeto.dias === null ? [] : objeto.dias;
  if (!Array.isArray(lista)) return null;

  const dias: number[] = [];
  for (const dia of lista) {
    const numero = inteiroNoIntervalo(dia, 0, 6);
    if (numero === null) return null;
    if (!dias.includes(numero)) dias.push(numero);
  }
  dias.sort((a, b) => a - b);

  return { dias, hora };
}

/** A leitura com os três estados — o que os parsers de gatilho de tempo usam. */
export function lerAgendaDoGatilho(bruto: unknown): LeituraDaAgenda {
  // `null` explícito é "sem agenda", como ausente: a tela grava `null` ao
  // limpar o campo, e isso precisa DESLIGAR a restrição em vez de derrubar a
  // regra (a mesma régua de `pipeline_id`, que a tela manda como `null`).
  if (bruto === undefined || bruto === null) return { estado: "ausente" };
  const agenda = agendaDoGatilho(bruto);
  return agenda ? { estado: "ok", agenda } : { estado: "invalida" };
}

/**
 * O dia da semana de uma data CIVIL (o calendário, não o instante).
 *
 * `Date.UTC` aqui só faz aritmética de calendário: nenhum fuso do processo entra
 * na conta, e o dia da semana é o da data que a organização vê no papel.
 */
export function diaDaSemanaDaParede(parede: { ano: number; mes: number; dia: number }): number {
  return new Date(Date.UTC(parede.ano, parede.mes - 1, parede.dia)).getUTCDay();
}

/**
 * A pergunta do gatilho: **esta parede casa com a agenda?**
 *
 * `null`/`undefined` = sem agenda = casa sempre (o modo de antes desta feature).
 * `dias` vazio = todo dia; com dias, só os escolhidos. A hora é a da PAREDE da
 * organização, comparada como inteiro — a varredura roda uma vez por hora, então
 * a resolução é a hora cheia.
 */
export function eDiaEHoraDaAgenda(
  agenda: AgendaDoGatilho | null | undefined,
  parede: { ano: number; mes: number; dia: number; hora: number },
): boolean {
  if (!agenda) return true;
  if (parede.hora !== agenda.hora) return false;
  if (agenda.dias.length === 0) return true;
  return agenda.dias.includes(diaDaSemanaDaParede(parede));
}
