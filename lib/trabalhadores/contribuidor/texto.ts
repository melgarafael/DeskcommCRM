/**
 * O que o Contribuidor tira do texto e o que ele não deixa sair. O comando do servidor (hostgator-setup-kit/contribuidor.sh)
 * faz o mesmo antes de perguntar à pessoa: as duas pontas passam pelos casos de tests/fixtures/contribuidor-dado-pessoal.tsv.
 */

/** A lista de docker/contribuidor/ocultos.py; o teste compara as duas. */
export const FAIXAS_OCULTAS: readonly (readonly [number, number])[] = [
  [0x0000, 0x0008], [0x000b, 0x001f], [0x007f, 0x009f], [0x00ad, 0x00ad], [0x034f, 0x034f], [0x0600, 0x0605],
  [0x061c, 0x061c], [0x06dd, 0x06dd], [0x070f, 0x070f], [0x0890, 0x0891], [0x08e2, 0x08e2], [0x115f, 0x1160],
  [0x17b4, 0x17b5], [0x180b, 0x180f], [0x200b, 0x200f], [0x2028, 0x202e], [0x2060, 0x206f], [0x2800, 0x2800],
  [0x3164, 0x3164], [0xe000, 0xf8ff], [0xfe00, 0xfe0f], [0xfeff, 0xfeff], [0xffa0, 0xffa0], [0xfff0, 0xfffb],
  [0x110bd, 0x110bd], [0x110cd, 0x110cd], [0x13430, 0x1343f], [0x1bca0, 0x1bca3], [0x1d173, 0x1d17a],
  [0xe0000, 0xe0fff], [0xf0000, 0x10ffff],
];
const OCULTOS = new RegExp(`[${FAIXAS_OCULTAS.map(([a, b]) => `\\u{${a.toString(16)}}-\\u{${b.toString(16)}}`).join("")}]`, "gu");

export const semOcultos = (texto: string): string =>
  texto.replace(/\r\n?/g, "\n").replace(OCULTOS, "").replaceAll("\u00a0", " ");

const ANTES = "(^|[^0-9.,/-])";
const DEPOIS = "([^0-9./-]|[./-]+([^0-9]|$)|$)";
/** Nem depois de um espaço: `€ 912 345 678` não é um valor seguido de outro número. */
const SEM_MAIS_NUMERO = "([^0-9 ()./_-]|[ ()./_-]+([^0-9 ()./_-]|$)|$)";
/** Número comum, que não é dado de ninguém: a expressão e o grupo em que está o que vem depois dele. */
const COMUNS = ([
  [`${ANTES}(19|20)[0-9]{2}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])${DEPOIS}`, 5], // 2026-12-29
  [`${ANTES}(0?[1-9]|[12][0-9]|3[01])[/.-](0?[1-9]|1[0-2])[/.-](19|20)[0-9]{2}${DEPOIS}`, 5], // 29/12/2026
  [`(^|[^0-9 )]|[^0-9) ] )(19|20)[0-9]{2} ?[/-] ?(19|20)[0-9]{2}${DEPOIS}`, 4], // 2025-2026, e não o fim de um telefone
  [`([$]|€) ?[0-9]{1,3}([.][0-9]{3})*(,[0-9]{1,2})${SEM_MAIS_NUMERO}`, 4], // R$ 1.250.000,00: sem os centavos, pode ser um documento
  [`${ANTES}[0-9]{1,3}([.]000)+${SEM_MAIS_NUMERO}`, 3], // 1.000.000, e não 12.345.000
  [`${ANTES}[0-9]{1,2}[.][0-9]{1,3}[.][0-9]{1,2}${DEPOIS}`, 2], // versão 1.173.0
] as const).map(([fonte, depois]) => [new RegExp(fonte, "g"), `$1#$${depois}`] as const);
/** Telefone, documento, conta ou código postal de qualquer país: sete algarismos ou mais, juntos ou separados. */
const NUMERO_DE_ALGUEM = /[0-9]([ .()/_-]{0,3}[0-9]){6,}/;
const EMAIL = /[^\s@]@[^\s@]+\.[A-Za-z]/;

/** `９` e `٩` são 9: em toda escrita, os dez algarismos vêm em fila. */
function emAlgarismoComum(letra: string): string {
  let antes = 0;
  while (/\p{Nd}/u.test(String.fromCodePoint(letra.codePointAt(0)! - antes - 1))) antes += 1;
  return String(antes % 10);
}

/** Vale para qualquer empresa: quem escreve pode citar o telefone de alguém de outro país. */
export function pareceDadoPessoal(texto: string): boolean {
  let t = texto.replace(/[^\P{Nd}0-9]/gu, emAlgarismoComum).replace(/[\t\u2000-\u200a\u202f\u205f\u3000]/g, " ").replace(/[\u2010-\u2015\u2212]/g, "-");
  for (let vez = 0; vez < 2; vez += 1) for (const [fonte, novo] of COMUNS) t = t.replace(fonte, novo); // duas: vizinhos dividem o espaço
  return EMAIL.test(t) || NUMERO_DE_ALGUEM.test(t);
}
