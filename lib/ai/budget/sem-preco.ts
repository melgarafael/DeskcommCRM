/**
 * A RÉGUA ÚNICA de "chamada sem preço conhecido" — uma linha de `llm_calls`
 * com `cost_cents` nulo NÃO é, por si só, um furo de medição.
 *
 * Duas linhas têm custo nulo sem que o modelo seja desconhecido:
 *
 *  - a de **FALHA** (`status = 'erro'`): o provedor recusou, nenhum token foi
 *    cobrado. Contá-la faz toda instalação com retentativa acender um aviso
 *    sobre um preço que ninguém precisa saber;
 *  - a de **transcrição pelo SERVIÇO** (degraus 0 a 3 da escada), quando o
 *    serviço não informou custo. Toda instalação de WhatsApp que recebe um
 *    áudio acenderia o mesmo aviso.
 *
 * O degrau 4 da escada — transcrição pelo modelo da organização — é cobrado por
 * token: sem preço na tabela, ele É o furo. Por isso o corte NÃO é pelo
 * `purpose` inteiro; é pela **origem da escolha gravada na linha**, e
 * transcrição sem origem conta (na dúvida, avisa).
 *
 * ═══ POR QUE ISTO MORA AQUI ═══
 *
 * A mesma pergunta é feita em dois lugares, por dois caminhos:
 *
 *  - `lib/ai/budget/check.ts` conta no banco, com filtro PostgREST
 *    (`.is("cost_cents", null).eq("status", "ok").or(FILTRO_DE_CHAMADA_SEM_PRECO)`);
 *  - `app/api/v1/admin/usage/route.ts` lê as linhas em páginas para somar custo
 *    e tokens, e conta em memória (`chamadaSemPrecoConta`).
 *
 * Duas cópias da mesma regra divergem na primeira mudança — e a que divergisse
 * ficaria contando falhas como "sem preço" sem nenhum teste reclamar, porque
 * cada lado só mediria o próprio número. Aqui a lista é UMA: o filtro SQL e o
 * predicado em memória são gerados dos mesmos termos.
 */
import { PONTO_TRANSCRICAO_DE_AUDIO } from "@/lib/ai/pontos/registro";
import { ORIGENS_DA_TRANSCRICAO_POR_SERVICO } from "@/lib/messaging/media/transcription";

/**
 * Origens de chamada que NÃO são furo de preço mesmo com `cost_cents` nulo.
 *
 * `reserva_da_assinatura` (#6304) é a linha de sucesso de quem caiu da
 * assinatura e foi atendido pela chave de reserva: o que ela registra é a
 * queda (motivo em `motivo_da_queda`), não uma chamada sem tabela de preço.
 * Sem esta lista o alerta de "sem preço" acenderia em toda queda de
 * assinatura — e o alerta existe para outro defeito.
 */
export const ORIGENS_LEGITIMAS_SEM_PRECO = ["reserva_da_assinatura"] as const;

/**
 * Filtro extra (AND com `FILTRO_DE_CHAMADA_SEM_PRECO`) que tira as origens
 * acima até quando elas têm `origem_da_escolha` preenchido. `is.null` fica na
 * mesma cláusula porque `neq` em SQL não pega nulo — e chamada sem origem
 * continua sendo contada como sem preço.
 */
export const FILTRO_DE_ORIGEM_FORA_DO_ALERTA = ORIGENS_LEGITIMAS_SEM_PRECO.map(
  (origem) => `origem_da_escolha.is.null,origem_da_escolha.neq.${origem}`,
);

/** Uma coluna da linha e a condição que faz a falta de preço CONTAR (não ser legítima). */
export type TermoDeChamadaSemPreco =
  | { tipo: "neq"; coluna: "purpose"; valor: string }
  | { tipo: "is"; coluna: "origem_da_escolha"; valor: null }
  | { tipo: "not.in"; coluna: "origem_da_escolha"; valor: readonly string[] };

/**
 * Os termos do `OR` do PostgREST. O `AND` que os precede é o mesmo nos dois
 * lados e está no predicado abaixo: `cost_cents is null` e `status = 'ok'`.
 */
export const TERMOS_DE_CHAMADA_SEM_PRECO: readonly TermoDeChamadaSemPreco[] = [
  // Qualquer chamada que não seja transcrição de áudio.
  { tipo: "neq", coluna: "purpose", valor: PONTO_TRANSCRICAO_DE_AUDIO },
  // Transcrição sem origem gravada: na dúvida, conta.
  { tipo: "is", coluna: "origem_da_escolha", valor: null },
  // Transcrição que NÃO foi feita por serviço que cobra por conta própria.
  {
    tipo: "not.in",
    coluna: "origem_da_escolha",
    valor: ORIGENS_DA_TRANSCRICAO_POR_SERVICO,
  },
];

function termoParaPostgrest(termo: TermoDeChamadaSemPreco): string {
  if (termo.tipo === "is") return `${termo.coluna}.is.null`;
  if (termo.tipo === "neq") return `${termo.coluna}.neq.${termo.valor}`;
  return `${termo.coluna}.not.in.(${termo.valor.join(",")})`;
}

/**
 * O argumento de `.or(...)` — para quem conta no banco. Derivado dos termos
 * acima, nunca escrito à mão.
 */
export const FILTRO_DE_CHAMADA_SEM_PRECO =
  TERMOS_DE_CHAMADA_SEM_PRECO.map(termoParaPostgrest).join(",");

/** O que a linha precisa trazer para a régua responder. */
export interface ChamadaAvaliavel {
  cost_cents?: number | null;
  status?: string | null;
  purpose?: string | null;
  origem_da_escolha?: string | null;
}

function termoCasa(chamada: ChamadaAvaliavel, termo: TermoDeChamadaSemPreco): boolean {
  const valor = chamada[termo.coluna] ?? null;
  if (termo.tipo === "is") return valor === null;
  // No SQL, `NULL` não casa com `neq` nem com `not.in` — a linha some do `OR`.
  if (valor === null) return false;
  if (termo.tipo === "neq") return valor !== termo.valor;
  return !termo.valor.includes(valor);
}

/**
 * A régua em memória, para quem já tem as linhas: custo desconhecido, chamada
 * que terminou bem, e que não seja transcrição feita por serviço próprio.
 */
export function chamadaSemPrecoConta(chamada: ChamadaAvaliavel): boolean {
  if (chamada.cost_cents != null) return false;
  if (chamada.status !== "ok") return false;
  if (ORIGENS_LEGITIMAS_SEM_PRECO.some((origem) => origem === chamada.origem_da_escolha)) return false;
  return TERMOS_DE_CHAMADA_SEM_PRECO.some((termo) => termoCasa(chamada, termo));
}
