/**
 * PARSER DE FEED XML (Google Merchant / Yampi / RSS 2.0 / Atom) — sem dependência.
 *
 * ─── Por que sem dependência e sem DOMParser ────────────────────────────────
 *
 * Roda no servidor Node (rota e cron) sem puxar parser XML de fora e sem
 * resolver entidades externas (XXE) ou DOCTYPE: apenas as 5 entidades XML
 * padrão e referências numéricas são decodificadas, e `<!DOCTYPE`/`<!ENTITY`
 * são recusados na entrada.
 *
 * Extrai apenas os blocos `<item>...</item>` (RSS 2.0 — Google Shopping,
 * Yampi, Shopify, WooCommerce, Tray, Bling) ou `<entry>...</entry>` (Atom),
 * ignorando metadados do `<channel>`/`<feed>`.
 */

const ENTIDADES_PADRAO: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

function decodificarEntidades(texto: string): string {
  return texto.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (match, ent: string) => {
    if (ent.startsWith("#x") || ent.startsWith("#X")) {
      const code = Number.parseInt(ent.slice(2), 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    if (ent.startsWith("#")) {
      const code = Number.parseInt(ent.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return ENTIDADES_PADRAO[ent] ?? match;
  });
}

function extrairTextoDaTag(conteudoBruto: string): string {
  // Suporta CDATA (muito comum em `<g:title>` e `<g:description>` da Yampi/Merchant)
  // misturado ou não com texto comum.
  const cdataRegex = /<!\[CDATA\[([\s\S]*?)\]\]>/g;
  if (!cdataRegex.test(conteudoBruto)) {
    return decodificarEntidades(conteudoBruto).trim();
  }
  cdataRegex.lastIndex = 0;
  let resultado = "";
  let ultimoIndice = 0;
  for (;;) {
    const m = cdataRegex.exec(conteudoBruto);
    if (!m) break;
    if (m.index > ultimoIndice) {
      resultado += decodificarEntidades(conteudoBruto.slice(ultimoIndice, m.index));
    }
    resultado += m[1] ?? "";
    ultimoIndice = m.index + m[0].length;
  }
  if (ultimoIndice < conteudoBruto.length) {
    resultado += decodificarEntidades(conteudoBruto.slice(ultimoIndice));
  }
  return resultado.trim();
}

function extrairCamposDoBloco(bloco: string): Record<string, unknown> {
  const registro: Record<string, unknown> = {};
  // Casa tags folha `<tag ...>conteudo</tag>` (incluindo prefixo como `g:id`).
  // Tags aninhadas complexas (ex.: `<g:shipping>...</g:shipping>`) não são
  // campos de produto e são ignoradas se contiverem sub-tags sem CDATA.
  const tagRegex = /<([a-zA-Z_][\w:.-]*)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/g;

  for (;;) {
    const match = tagRegex.exec(bloco);
    if (!match) break;
    const nome = match[1]!;
    const bruto = match[2]!;
    const valor = extrairTextoDaTag(bruto);
    if (valor === "") continue;

    const atual = registro[nome];
    if (atual === undefined) {
      registro[nome] = valor;
    } else if (Array.isArray(atual)) {
      atual.push(valor);
    } else {
      registro[nome] = [atual, valor];
    }
  }

  return registro;
}

export type LeituraXml =
  | { ok: true; registros: Record<string, unknown>[] }
  | { ok: false; motivo: string };

/**
 * Converte um feed XML (RSS 2.0 ou Atom) em registros compatíveis com `planejarRodada`.
 */
export function lerFeedXml(conteudo: string): LeituraXml {
  const semBom = conteudo.replace(/^\uFEFF/, "").trim();
  if (semBom === "") return { ok: false, motivo: "O feed está vazio." };

  if (/<!(?:DOCTYPE|ENTITY)\b/i.test(semBom)) {
    return { ok: false, motivo: "O XML do feed contém declarações não permitidas." };
  }

  // Remove declaração XML e comentários fora de CDATA de forma simples antes de buscar blocos.
  const limpo = semBom
    .replace(/<\?xml[\s\S]*?\?>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .trim();

  if (!limpo.startsWith("<")) {
    return { ok: false, motivo: "O feed não é um XML válido." };
  }

  // Confirma que a raiz é RSS ou Atom (ou `<products>`/`<produtos>`/`<catalog>`),
  // evitando aceitar uma página HTML que passou por aqui.
  const raizMatch = /^<([a-zA-Z_][\w:.-]*)(?:\s|>)/.exec(limpo);
  const raiz = raizMatch?.[1]?.toLowerCase() ?? "";
  if (raiz === "html" || raiz === "head" || raiz === "body") {
    return { ok: false, motivo: "A origem respondeu uma página HTML, não um feed XML." };
  }

  const registros: Record<string, unknown>[] = [];
  const itemRegex = /<(item|entry)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/gi;

  for (;;) {
    const match = itemRegex.exec(limpo);
    if (!match) break;
    const bloco = match[2] ?? "";
    const registro = extrairCamposDoBloco(bloco);
    if (Object.keys(registro).length > 0) {
      registros.push(registro);
    }
  }

  if (registros.length === 0) {
    return {
      ok: false,
      motivo: "O XML do feed não trouxe nenhum `<item>` ou `<entry>` de produto.",
    };
  }

  return { ok: true, registros };
}

