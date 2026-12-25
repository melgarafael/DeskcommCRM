/**
 * Base das regras léxicas em UCRANIANO.
 *
 * Os normalizadores pt/es fazem NFD e apagam os diacríticos — em cirílico isso
 * transforma "й" em "и" e "ї" em "і". E o `\b` do JS é ASCII: não enxerga
 * fronteira de palavra cirílica. Por isso o ucraniano tem normalização e
 * fronteiras próprias, num lugar só.
 */

/** Minúsculas, sem marca de tonicidade, com o apóstrofo unificado em `'`. */
export function normalizarUk(texto: string): string {
  return texto
    .normalize("NFD")
    .replace(/\u0301/g, "")
    .normalize("NFC")
    .toLowerCase()
    .replace(/[’ʼ‘`´]/g, "'");
}

/**
 * Compila um padrão ucraniano. Atalhos: `«` início de palavra, `»` fim de
 * palavra, `§` o resto da palavra (flexão), `…` até 40 caracteres sem sair da frase.
 */
export function uk(fonte: string, flags = "u"): RegExp {
  return new RegExp(
    fonte
      .replaceAll("«", "(?<![\\p{L}\\p{N}'])")
      .replaceAll("»", "(?![\\p{L}\\p{N}'])")
      .replaceAll("§", "[\\p{L}']*")
      .replaceAll("…", "[^.!?\\n]{0,40}?"),
    flags,
  );
}
