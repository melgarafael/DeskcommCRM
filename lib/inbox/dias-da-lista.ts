/**
 * OS SEPARADORES DE DIA DA LISTA DO INBOX (#5589).
 *
 * No celular a lista não tinha nenhuma pista de "o que é de hoje": o horário do
 * canto diz `14:32` para hoje e `ontem` para ontem, mas some no meio de vinte
 * linhas. O cabeçalho de dia — `Hoje`, `Ontem`, `seg., 03/12` — é o que deixa a
 * aba Automático legível de relance, como o mockup da #5465 mostra.
 *
 * ─── Por que isto é um arquivo, e não uma função dentro da lista ────────────
 *
 * A régua é PURA e recebe o `agora` por parâmetro: uma função que lê
 * `Date.now()` por dentro não se testa (o caso diria "Hoje" e rodaria amanhã
 * dizendo "Ontem"). Recebendo o `Locale` e o `t` por parâmetro, ela também não
 * depende de provider nenhum — o mesmo desenho de `hora-curta.ts`, ao lado.
 *
 * O fuso é o do navegador, como no resto da lista (`horaCurta` e a chave do
 * agrupamento da agenda): a conversa é lida por quem atende, no fuso de quem
 * atende. O fuso da ORGANIZAÇÃO é assunto das telas que prometem data de
 * calendário (Agenda, Relatórios); aqui o rótulo acompanha a hora que a linha
 * já mostra.
 */
import { format, isSameDay, subDays } from "date-fns";
import type { Locale } from "date-fns";

/** A data de uma string ISO, ou `null` para vazio/inválido. */
export function diaDaConversa(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  const quando = new Date(iso);
  // Dado legado com `"Invalid Date"` não pode virar separador em branco.
  return Number.isNaN(quando.getTime()) ? null : quando;
}

/**
 * Duas conversas caem no MESMO separador?
 *
 * Ausência dos dois lados conta como o mesmo dia (nenhum separador é desenhado);
 * ausência de um lado só NÃO conta — o lado sem data não pode herdar o rótulo
 * do vizinho.
 */
export function mesmoDiaDaLista(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  const da = diaDaConversa(a);
  const db = diaDaConversa(b);
  if (!da && !db) return true;
  if (!da || !db) return false;
  return isSameDay(da, db);
}

/**
 * O rótulo do separador: `Hoje`, `Ontem` ou `seg., 03/12`.
 *
 * `isYesterday` do date-fns lê o relógio do sistema; aqui o "ontem" é medido
 * contra o `agora` recebido, pela mesma razão do `horaCurta`.
 *
 * O formato curto (`EEE, dd/MM`) é o do mockup. O ano fica fora de propósito:
 * a lista é de conversas recentes, e quatro dígitos a mais empurram o rótulo
 * para fora da coluna no celular.
 */
export function rotuloDoDiaDaLista(
  iso: string | null | undefined,
  locale: Locale,
  agora: Date = new Date(),
  t: (texto: string) => string = (texto) => texto,
): string {
  const quando = diaDaConversa(iso);
  if (!quando) return "";
  if (isSameDay(quando, agora)) return t("Hoje");
  if (isSameDay(quando, subDays(agora, 1))) return t("Ontem");
  return format(quando, "EEE, dd/MM", { locale });
}
