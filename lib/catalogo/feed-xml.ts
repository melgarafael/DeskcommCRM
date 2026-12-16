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

/**
 * ─── Varredura por cursor ───────────────────────────────────────────────────
 *
 * Cada busca parte de onde a anterior parou (ou de uma tabela de fechamentos
 * montada numa passada só): a leitura custa o tamanho do texto. O que é aceito
 * é o mesmo de `/<tag>([\s\S]*?)<\/tag>/g`: a primeira `</tag>` depois da
 * abertura fecha, e abertura sem fechamento é ignorada.
 */

/**
 * Remove os trechos `abre…fecha` (sem diferenciar maiúsculas, `abre` e `fecha`
 * em minúsculas); o que abre e não fecha fica como está.
 */
function semTrechos(texto: string, abre: string, fecha: string): string {
  // Minúscula só no ASCII: o índice achado na cópia vale no original.
  const busca = texto.replace(/[A-Z]+/g, (letras) => letras.toLowerCase());
  let saida = "";
  let cursor = 0;
  for (;;) {
    const inicio = busca.indexOf(abre, cursor);
    if (inicio === -1) return saida + texto.slice(cursor);
    const fim = busca.indexOf(fecha, inicio + abre.length);
    if (fim === -1) return saida + texto.slice(cursor);
    saida += texto.slice(cursor, inicio);
    cursor = fim + fecha.length;
  }
}

function extrairTextoDaTag(conteudoBruto: string): string {
  // Suporta CDATA (muito comum em `<g:title>` e `<g:description>` da Yampi/Merchant)
  // misturado ou não com texto comum.
  let resultado = "";
  let cursor = 0;
  for (;;) {
    const inicio = conteudoBruto.indexOf("<![CDATA[", cursor);
    const fim = inicio === -1 ? -1 : conteudoBruto.indexOf("]]>", inicio + 9);
    if (fim === -1) break;
    resultado += decodificarEntidades(conteudoBruto.slice(cursor, inicio));
    resultado += conteudoBruto.slice(inicio + 9, fim);
    cursor = fim + 3;
  }
  return (resultado + decodificarEntidades(conteudoBruto.slice(cursor))).trim();
}

const NOME_DA_TAG = /[a-zA-Z_][\w:.-]*/y;
const FECHAMENTO = /<\/([a-zA-Z_][\w:.-]*)>/g;
const ESPACO = /\s/;

/**
 * Os elementos `<nome …>conteúdo</nome>` do texto, na ordem, sem sobreposição.
 * `chave` decide o que conta como o mesmo nome (o RSS aceita `<ITEM>`; a tag
 * folha não) e `aceita` filtra as aberturas que interessam.
 */
function elementos(
  texto: string,
  chave: (nome: string) => string,
  aceita: (chaveDoNome: string) => boolean,
): { nome: string; conteudo: string }[] {
  // Os fechamentos de cada nome, em ordem, numa passada só.
  const fechamentos = new Map<string, { posicoes: number[]; proximo: number }>();
  FECHAMENTO.lastIndex = 0;
  for (let m = FECHAMENTO.exec(texto); m; m = FECHAMENTO.exec(texto)) {
    const k = chave(m[1]!);
    if (!aceita(k)) continue;
    const lista = fechamentos.get(k) ?? { posicoes: [], proximo: 0 };
    lista.posicoes.push(m.index);
    fechamentos.set(k, lista);
  }

  const achados: { nome: string; conteudo: string }[] = [];
  let maior = -1; // o próximo `>` já localizado — vale para toda abertura antes dele
  let cursor = texto.indexOf("<");
  while (cursor !== -1) {
    NOME_DA_TAG.lastIndex = cursor + 1;
    const nome = NOME_DA_TAG.exec(texto)?.[0];
    const depois = cursor + 1 + (nome?.length ?? 0);
    const lista = nome ? fechamentos.get(chave(nome)) : undefined;
    if (nome && lista && (texto[depois] === ">" || ESPACO.test(texto[depois] ?? ""))) {
      if (maior < depois) maior = texto.indexOf(">", depois);
      if (maior === -1) break;
      const inicioDoConteudo = maior + 1;
      while (lista.proximo < lista.posicoes.length && lista.posicoes[lista.proximo]! < inicioDoConteudo) {
        lista.proximo += 1;
      }
      const fecho = lista.posicoes[lista.proximo];
      if (fecho !== undefined) {
        achados.push({ nome, conteudo: texto.slice(inicioDoConteudo, fecho) });
        cursor = texto.indexOf("<", fecho + nome.length + 3);
        continue;
      }
    }
    cursor = texto.indexOf("<", cursor + 1);
  }
  return achados;
}

function extrairCamposDoBloco(bloco: string): Record<string, unknown> {
  const registro: Record<string, unknown> = {};
  // Tags folha `<tag ...>conteudo</tag>` (incluindo prefixo como `g:id`). Uma tag
  // com sub-tags (ex.: `<g:shipping>`) entra inteira, como texto, e as de dentro
  // não viram campo — nenhum apelido do feed casa com elas.
  for (const { nome, conteudo } of elementos(bloco, (n) => n, () => true)) {
    const valor = extrairTextoDaTag(conteudo);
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
  const limpo = semTrechos(semTrechos(semBom, "<?xml", "?>"), "<!--", "-->").trim();

  if (!limpo.startsWith("<")) {
    return { ok: false, motivo: "O feed não é um XML válido." };
  }

  // Ignore processing instructions around the root and markup-like text in
  // CDATA during this check. Item extraction still uses the original text.
  const semCdata = semTrechos(limpo, "<![cdata[", "]]>");
  const documento = semTrechos(semCdata, "<?", "?>").trim();
  const raizMatch = /^<([a-zA-Z_][\w:.-]*)(?:\s|>)/.exec(documento);
  const raiz = raizMatch?.[1]?.toLowerCase() ?? "";
  if (raiz === "html" || raiz === "head" || raiz === "body") {
    return { ok: false, motivo: "A origem respondeu uma página HTML, não um feed XML." };
  }

  // A partial download can contain complete items. The sync would otherwise
  // deactivate any product whose item came after the cut.
  const fechamento = /<\/([a-zA-Z_][\w:.-]*)\s*>$/.exec(documento);
  if (!raiz || fechamento?.[1]?.toLowerCase() !== raiz || documento.includes("<![CDATA[")) {
    return { ok: false, motivo: "O feed não é um XML válido." };
  }

  const registros: Record<string, unknown>[] = [];
  const blocos = elementos(
    limpo,
    (nome) => nome.toLowerCase(),
    (nome) => nome === "item" || nome === "entry",
  );
  for (const { conteudo } of blocos) {
    const registro = extrairCamposDoBloco(conteudo);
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

