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

/** Motivo devolvido quando o negócio selecionado não tem contato vinculado (#5411). */
export const MOTIVO_SEM_CONTATO = "sem_contato";

/** O número de saída do contato — a sessão de canal da conversa dele. */
export interface DbDaInscricaoEmLote {
  /** `null` = contato sem conversa/número resolvível. */
  numeroDoContato(contactId: string): Promise<string | null>;
  /**
   * `crm_leads.contact_id` do negócio DENTRO DA ORGANIZAÇÃO (#5411).
   * `null` = negócio sem contato vinculado (ou que não existe nesta org).
   * O lote do quadro recebe ids de NEGÓCIO; quem os traduz em contato é este.
   */
  contatoDoNegocio?(leadId: string): Promise<string | null>;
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
  /** Negócio de origem quando o lote veio de `lead_ids` (#5411). */
  lead_id?: string;
  /** `null` quando o negócio não tem contato vinculado. */
  contact_id: string | null;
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
  /**
   * O fuso em que a primeira vaga foi calculada. Vai na prévia para a tela
   * mostrar a hora de PAREDE do tenant, e não o UTC do ISO (#5411).
   */
  fuso: string;
  /**
   * O NOME do número para a tela (apelido ou telefone, via `nomeDoCanal`).
   * `numero` é o `channel_session_id` — um UUID que o operador não reconhece —
   * e quem preenche este campo é a rota, que lê `channel_sessions` da org.
   */
  rotulo?: string;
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

type EntradaResolvida = { leadId?: string; contactId: string | null };

/**
 * Traduz os IDs recebidos em contatos ÚNICOS, na ordem:
 *
 *   - cada `leadId` vira `crm_leads.contact_id` pelo `db.contatoDoNegocio`;
 *     negócio sem contato vira uma entrada de RECUSA (não some em silêncio);
 *   - dois negócios do mesmo contato (ou contato repetido no corpo) contam
 *     UMA vez — a inscrição é por contato, e duas linhas vivas do mesmo
 *     contato seriam recusadas pela cerca do banco;
 *   - `contactIds` diretos continuam aceitos (compatibilidade da rota).
 */
async function resolverEntradas(
  deps: DepsDaInscricaoEmLote,
  input: { contactIds?: string[]; leadIds?: string[] },
): Promise<EntradaResolvida[]> {
  const entradas: EntradaResolvida[] = [];
  const contatosVistos = new Set<string>();
  const leadsVistos = new Set<string>();

  for (const leadId of input.leadIds ?? []) {
    if (leadsVistos.has(leadId)) continue;
    leadsVistos.add(leadId);
    const contactId = deps.db.contatoDoNegocio ? await deps.db.contatoDoNegocio(leadId) : null;
    if (!contactId) {
      entradas.push({ leadId, contactId: null });
      continue;
    }
    if (contatosVistos.has(contactId)) continue;
    contatosVistos.add(contactId);
    entradas.push({ leadId, contactId });
  }

  for (const contactId of input.contactIds ?? []) {
    if (contatosVistos.has(contactId)) continue;
    contatosVistos.add(contactId);
    entradas.push({ contactId });
  }

  return entradas;
}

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
  input: { contactIds?: string[]; leadIds?: string[]; ritmo: RitmoDoLote },
): Promise<ResumoDaInscricaoEmLote> {
  const agora = deps.clock();
  const aceitosPorNumero = new Map<string, number>();
  const itens: ItemDoLote[] = [];
  const entradas = await resolverEntradas(deps, input);

  for (const entrada of entradas) {
    if (entrada.contactId === null) {
      itens.push({
        lead_id: entrada.leadId,
        contact_id: null,
        ok: false,
        motivo: MOTIVO_SEM_CONTATO,
      });
      continue;
    }
    const contactId = entrada.contactId;
    const identificacao = entrada.leadId ? { lead_id: entrada.leadId } : {};

    const numero = (await deps.db.numeroDoContato(contactId)) ?? NUMERO_DESCONHECIDO;
    const indice = aceitosPorNumero.get(numero) ?? 0;
    const vaga = vagaDoLote(input.ritmo, agora, indice);

    const resultado = await deps.db.inscreve(contactId, vaga.next_eval_at);
    if (!resultado.ok) {
      itens.push({ ...identificacao, contact_id: contactId, ok: false, motivo: resultado.code });
      continue;
    }
    aceitosPorNumero.set(numero, indice + 1);
    itens.push({
      ...identificacao,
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
      fuso: input.ritmo.fuso,
    });
  }
  previa.sort((a, b) => a.numero.localeCompare(b.numero));

  const aceitos = itens.filter((i) => i.ok).length;
  return { aceitos, recusados: itens.length - aceitos, itens, previa };
}

/**
 * A PRÉVIA DO LOTE, SEM INSCREVER NADA (#5411).
 *
 * A tela precisa mostrar "quantos entram por dia, quantos dias e a primeira
 * vaga" ANTES de confirmar. Calcular isso no cliente exigiria o número de saída
 * de cada contato — que só o servidor resolve (a conversa mais recente) — e uma
 * segunda cópia de `vagaDoLote`. Então a MESMA rota responde a prévia com
 * `simular: true`, sem chamar `inscreve`: nenhum contato é inscrito.
 *
 * `aceitos` aqui é PROJEÇÃO: todos os contatos únicos do lote, agrupados pelo
 * número que o servidor encontrou. Recusas (contato já inscrito, sem canal) só
 * aparecem na resposta da confirmação — antes de escrever não há como saber.
 */
export async function preverEmLote(
  deps: DepsDaInscricaoEmLote,
  input: { contactIds?: string[]; leadIds?: string[]; ritmo: RitmoDoLote },
): Promise<{ total: number; previa: PreviaDoNumero[]; recusas: ItemDoLote[] }> {
  const agora = deps.clock();
  const porNumero = new Map<string, number>();
  const recusas: ItemDoLote[] = [];
  const entradas = await resolverEntradas(deps, input);

  for (const entrada of entradas) {
    if (entrada.contactId === null) {
      recusas.push({
        lead_id: entrada.leadId,
        contact_id: null,
        ok: false,
        motivo: MOTIVO_SEM_CONTATO,
      });
      continue;
    }
    const numero = (await deps.db.numeroDoContato(entrada.contactId)) ?? NUMERO_DESCONHECIDO;
    porNumero.set(numero, (porNumero.get(numero) ?? 0) + 1);
  }

  const previa: PreviaDoNumero[] = [];
  for (const [numero, aceitos] of porNumero) {
    previa.push({
      numero,
      aceitos,
      por_dia: input.ritmo.por_dia,
      dias: diasDoLote(input.ritmo, aceitos),
      primeiro_inicio: vagaDoLote(input.ritmo, agora, 0).next_eval_at.toISOString(),
      fuso: input.ritmo.fuso,
    });
  }
  previa.sort((a, b) => a.numero.localeCompare(b.numero));

  const total = entradas.filter((e) => e.contactId !== null).length;
  return { total, previa, recusas };
}
