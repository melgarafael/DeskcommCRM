/**
 * INSCRIÇÃO EM LOTE COM RITMO POR NÚMERO (#5349).
 *
 * O lote NÃO é um caminho novo de inscrição: cada contato passa pelo MESMO
 * `enrollFollowupFlow` da inscrição individual (posse de fluxo, uma inscrição
 * viva por lead, gate do agente, fronteira de atendimento). A única diferença é
 * que o lote informa um `next_eval_at` FUTURO, calculado por número de saída —
 * é o que impede as dezenas de primeiras mensagens do mesmo número na mesma
 * janela.
 *
 * Duas decisões que o teste fixa:
 *   - a vaga conta apenas inscrição ACEITA: recusa (23505, sem canal) não
 *     consome ritmo, senão um lote cheio de contatos já inscritos empurraria os
 *     demais para dias além do necessário;
 *   - contato sem número resolvido cai no grupo `sem_numero`, que também é
 *     paced. Não saber o número não é licença para rajada.
 */
import {
  diasDoLote,
  vagaDoLote,
  type RitmoDoLote,
} from "./ritmo-do-lote";

/** O número de saída do contato — a sessão de canal da conversa dele. */
export interface DbDaInscricaoEmLote {
  /** `null` = contato sem conversa/número resolvível. */
  numeroDoContato(contactId: string): Promise<string | null>;
  /**
   * A inscrição de UM contato, com o início agendado. Reusa
   * `enrollFollowupFlow`; o resultado é o mesmo tipo da inscrição individual.
   */
  inscreve(
    contactId: string,
    nextEvalAt: Date,
  ): Promise<
    | { ok: true; enrollment_id: string | null }
    | { ok: false; code: string; message: string }
  >;
}

export interface DepsDaInscricaoEmLote {
  db: DbDaInscricaoEmLote;
  clock: () => Date;
}

export interface ItemDoLote {
  contact_id: string;
  ok: boolean;
  enrollment_id?: string | null;
  next_eval_at?: string;
  /** Motivo da recusa, no mesmo código que a inscrição individual devolve. */
  motivo?: string;
}

export interface PreviaDoNumero {
  numero: string;
  aceitos: number;
  por_dia: number;
  dias: number;
  /** Início da primeira vaga (ISO) — o "a partir de amanhã às 10h" da tela. */
  primeiro_inicio: string;
}

export interface ResumoDaInscricaoEmLote {
  aceitos: number;
  recusados: number;
  itens: ItemDoLote[];
  /** Quantos entram por dia em cada número — o que a tela mostra antes de confirmar. */
  previa: PreviaDoNumero[];
}

export const NUMERO_DESCONHECIDO = "sem_numero";

/** Teto de contatos por lote: acima disso a chamada vira uma importação, não um lote. */
export const MAX_CONTATOS_POR_LOTE = 200;

/**
 * Inscreve os contatos em ordem, distribuindo o início por número.
 *
 * Sequencial de propósito: o contador de vagas por número é o estado que
 * garante o teto, e duas inscrições concorrentes do mesmo número leriam o mesmo
 * contador. O custo é uma ida ao banco por contato — o mesmo da inscrição
 * individual repetida, que é o que o operador fazia à mão.
 */
export async function inscreverEmLote(
  deps: DepsDaInscricaoEmLote,
  input: { contactIds: string[]; ritmo: RitmoDoLote },
): Promise<ResumoDaInscricaoEmLote> {
  const agora = deps.clock();
  const vistos = new Set<string>();
  const aceitosPorNumero = new Map<string, number>();
  const itens: ItemDoLote[] = [];

  for (const contactId of input.contactIds) {
    // Duplicata no corpo é ruído do cliente, não erro: vale a primeira.
    if (vistos.has(contactId)) continue;
    vistos.add(contactId);

    const numero = (await deps.db.numeroDoContato(contactId)) ?? NUMERO_DESCONHECIDO;
    const indice = aceitosPorNumero.get(numero) ?? 0;
    const vaga = vagaDoLote(input.ritmo, agora, indice);

    const resultado = await deps.db.inscreve(contactId, vaga.next_eval_at);
    if (!resultado.ok) {
      itens.push({ contact_id: contactId, ok: false, motivo: resultado.code });
      continue;
    }
    aceitosPorNumero.set(numero, indice + 1);
    itens.push({
      contact_id: contactId,
      ok: true,
      enrollment_id: resultado.enrollment_id,
      next_eval_at: vaga.next_eval_at.toISOString(),
    });
  }

  const previa: PreviaDoNumero[] = [];
  for (const [numero, aceitos] of aceitosPorNumero) {
    previa.push({
      numero,
      aceitos,
      por_dia: input.ritmo.por_dia,
      dias: diasDoLote(input.ritmo, aceitos),
      primeiro_inicio: vagaDoLote(input.ritmo, agora, 0).next_eval_at.toISOString(),
    });
  }
  previa.sort((a, b) => a.numero.localeCompare(b.numero));

  const aceitos = itens.filter((i) => i.ok).length;
  return { aceitos, recusados: itens.length - aceitos, itens, previa };
}
