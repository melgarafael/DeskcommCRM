/**
 * O MARKDOWN QUE O PDF DA PROPOSTA ENTENDE: negrito, itálico, título e lista.
 *
 * Subconjunto de propósito. O texto de hoje foi escrito como texto puro, e o
 * que não for marcação inequívoca tem de sair como estava: `5 * 3`,
 * `nome_do_campo` e a linha de assinatura (`____/____/______`) não viram itálico.
 */
export interface Trecho {
  texto: string;
  negrito: boolean;
  italico: boolean;
}

export interface LinhaDoTexto {
  tipo: "texto" | "titulo" | "item";
  /** `•` ou `1.`, só em `item`. */
  marcador: string | null;
  trechos: Trecho[];
}

const MARCACAO =
  /\*\*(?=\S)(.+?)(?<=\S)\*\*(?!\*)|(?<![\w*])\*(?=[^\s*])([^*]*?)(?<=[^\s*])\*(?![\w*])|(?<![\w_])_(?=[^\s_])([^_]*?)(?<=[^\s_])_(?![\w_])/g;

export function trechosDaLinha(texto: string, negrito = false): Trecho[] {
  const trechos: Trecho[] = [];
  const juntar = (t: string, italico: boolean) => {
    if (t !== "") trechos.push({ texto: t, negrito, italico });
  };
  let fim = 0;
  for (const m of texto.matchAll(MARCACAO)) {
    juntar(texto.slice(fim, m.index), false);
    // Itálico pode morar dentro do negrito; o contrário é raro e sai cru.
    if (m[1] !== undefined) trechos.push(...trechosDaLinha(m[1], true));
    else juntar((m[2] ?? m[3])!, true);
    fim = m.index + m[0].length;
  }
  juntar(texto.slice(fim), false);
  return trechos;
}

export function linhasDoTexto(texto: string): LinhaDoTexto[] {
  return texto.split(/\r?\n/).map((linha): LinhaDoTexto => {
    const titulo = /^#{1,6}\s+(.+)$/.exec(linha);
    if (titulo) return { tipo: "titulo", marcador: null, trechos: trechosDaLinha(titulo[1]!, true) };
    const item = /^\s*(?:([-*•])|(\d{1,3}[.)]))\s+(.+)$/.exec(linha);
    if (item) return { tipo: "item", marcador: item[2] ?? "•", trechos: trechosDaLinha(item[3]!) };
    return { tipo: "texto", marcador: null, trechos: trechosDaLinha(linha) };
  });
}
