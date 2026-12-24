/**
 * Leitura de planilha neutra (CSV e XLSX), usada pelo import B2B e pela prospecção.
 *
 * Mora em `lib/planilha/` e não em `lib/crm-b2b/` porque o módulo B2B pode estar
 * desligado, e a prospecção (núcleo) não importa de dentro de um módulo.
 *
 * CSV uses the shared import parser (`lib/csv/texto.ts`), including delimiter
 * detection and rejection of unclosed fields, and the existing Latin-1 decoder.
 *
 * XLSX é lido com `fflate`, que JÁ está instalado (o pacote de skills descompacta
 * com ele). O PR original trazia `exceljs` só para isto: MIT, mas 21,8 MB
 * desempacotado, nove dependências diretas (archiver, unzipper, jszip, tmp…) e
 * ~100 pacotes novos no lockfile, para ler a PRIMEIRA aba de uma planilha. Um
 * `.xlsx` é um zip de XML; o que se lê aqui é o mínimo desse formato: a primeira
 * aba do `workbook.xml`, a tabela de textos compartilhados e as células. O que
 * fica de fora de propósito: fórmula (vale o último valor calculado, que o Excel
 * grava), estilo, data (sai o número de série; nenhum campo importado é data) e
 * `.xls` binário antigo — este é recusado com mensagem, em vez de virar lixo.
 */
import { strFromU8, unzipSync } from "fflate";

import { decodificarCsv } from "@/lib/contacts/csv";
import { lerCsvDeImportacao } from "@/lib/csv/texto";

export type SheetMatrix = {
  headers: string[];
  rows: string[][];
  /** Posição original de cada entrada de `rows`, quando lida de um arquivo. */
  rowNumbers?: number[];
};
type LinhaLida = { cells: string[]; rowNumber: number };

export const IMPORT_MAX_BYTES = 2 * 1024 * 1024;
export const IMPORT_MAX_DATA_ROWS = 2_000;
/**
 * Teto do XML DESCOMPACTADO da aba somada aos textos compartilhados. Os 2 MB do
 * upload são do zip; XML repetitivo comprime 100x, e sem este teto um arquivo
 * pequeno vira centenas de megabytes de memória no servidor.
 */
const XLSX_MAX_XML_BYTES = 40 * 1024 * 1024;
/** O teto para a lista de abas e os vínculos dela, somados. */
const XLSX_MAX_INDICE_BYTES = 8 * 1024 * 1024;
/** Um texto do XML, antes de decodificar. A célula do Excel tem até 32.767 caracteres. */
const XLSX_MAX_TEXTO = 1024 * 1024;
const XLSX_MAX_ROW_NUMBER = 1_048_576;
/** `XFD`, a última coluna do formato. */
const XLSX_MAX_COLUNAS = 16_384;
/** Linhas vezes a largura do cabeçalho: é o que a planilha normalizada ocupa. */
const MAX_CELULAS = 2_000_000;
/** Soma do texto das células: a planilha lida não passa do tamanho do XML que a trouxe. */
const MAX_CARACTERES = XLSX_MAX_XML_BYTES;
const ILEGIVEL = "Não consegui ler o arquivo XLSX.";
const linhasDemais = (maxLinhas: number) => `Máximo de ${maxLinhas} linhas de dados.`;
const GRANDE_DEMAIS = "Planilha grande demais para importar de uma vez.";

class TextoGrandeDemais extends Error {}

export type Leitura = { ok: true; sheet: SheetMatrix } | { ok: false; error: string };

export function isXlsxFilename(name: string): boolean {
  return name.toLowerCase().endsWith(".xlsx");
}

export function isCsvFilename(name: string): boolean {
  return name.toLowerCase().endsWith(".csv");
}

export type OpcoesDeLeitura = { maxLinhas?: number };

export async function parseImportFile(
  bytes: ArrayBuffer,
  filename: string,
  opcoes: OpcoesDeLeitura = {},
): Promise<Leitura> {
  const maxLinhas = opcoes.maxLinhas ?? IMPORT_MAX_DATA_ROWS;
  if (bytes.byteLength > IMPORT_MAX_BYTES) {
    return { ok: false, error: `Arquivo maior que ${IMPORT_MAX_BYTES} bytes.` };
  }
  if (isXlsxFilename(filename)) {
    try {
      return parseXlsx(bytes, maxLinhas);
    } catch (erro) {
      if (erro instanceof TextoGrandeDemais) return { ok: false, error: GRANDE_DEMAIS };
      throw erro;
    }
  }
  if (isCsvFilename(filename)) return parseCsvBytes(bytes, maxLinhas);
  return { ok: false, error: "Formato não suportado — envie .csv ou .xlsx." };
}

/** Cabeçalho + linhas, cada linha aparada ou completada até a largura do cabeçalho. */
function matrizParaPlanilha(matrix: LinhaLida[], maxLinhas: number): Leitura {
  if (matrix.length < 2) {
    return { ok: false, error: "Preciso de cabeçalho e ao menos uma linha de dados." };
  }
  const headers = matrix[0]!.cells.map((h) => h.trim());
  const rows = matrix.slice(1);
  if (rows.length > maxLinhas) {
    return { ok: false, error: linhasDemais(maxLinhas) };
  }
  const width = headers.length;
  if (width * rows.length > MAX_CELULAS) return { ok: false, error: GRANDE_DEMAIS };
  const normalized = rows.map(({ cells }) => {
    const out = cells.slice(0, width);
    while (out.length < width) out.push("");
    return out;
  });
  return {
    ok: true,
    sheet: { headers, rows: normalized, rowNumbers: rows.map(({ rowNumber }) => rowNumber) },
  };
}

function parseCsvBytes(bytes: ArrayBuffer, maxLinhas: number): Leitura {
  const decoded = decodificarCsv(bytes);
  if ("erro" in decoded) return { ok: false, error: decoded.erro };
  const csv = lerCsvDeImportacao(decoded.texto);
  if (csv.erro !== undefined) return { ok: false, error: csv.erro };
  return matrizParaPlanilha(csv.linhas, maxLinhas);
}

const ENTIDADES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decodificarXml(texto: string): string {
  if (texto.length > XLSX_MAX_TEXTO) throw new TextoGrandeDemais();
  return texto.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (inteira, e: string) => {
    if (e[0] === "#") {
      const codigo = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return codigo <= 0x10ffff ? String.fromCodePoint(codigo) : inteira;
    }
    return ENTIDADES[e.toLowerCase()] ?? inteira;
  });
}

/**
 * As tags `<nome …>`, na ordem: atributos e corpo (vazio na que se fecha
 * sozinha). A que abre e não fecha fica de fora. O XML é lido uma vez só.
 */
function* elementos(xml: string, nome: "row" | "c"): Generator<[attrs: string, corpo: string]> {
  const abertura = new RegExp(`<${nome}\\b([^>]*)(>|$)`, "g");
  const fecho = `</${nome}>`;
  let temFecho = true;
  for (let m = abertura.exec(xml); m?.[2]; m = abertura.exec(xml)) {
    const attrs = m[1] ?? "";
    if (attrs.endsWith("/")) {
      yield [attrs.slice(0, -1), ""];
      continue;
    }
    const inicio = abertura.lastIndex;
    const fim: number = temFecho ? xml.indexOf(fecho, inicio) : -1;
    temFecho = fim >= 0;
    if (!temFecho) continue;
    yield [attrs, xml.slice(inicio, fim)];
    abertura.lastIndex = fim + fecho.length;
  }
}

// Nas leituras com `(fecho|$)`, o grupo do fecho vazio é a tag que não fecha: a
// leitura vai até o fim do texto uma vez só, e a tag fica de fora.

/** O texto de um `<si>` ou `<is>`: todos os `<t>`, inclusive os de texto rico (`<r><t>`). */
function textoDosRuns(xml: string): string {
  let out = "";
  for (const m of xml.matchAll(/<t(?:\s[^>]*)?(?:>([\s\S]*?)(<\/t>|$)|$)/g)) {
    if (m[2]) out += decodificarXml(m[1] ?? "");
  }
  return out;
}

/** "A" → 0, "Z" → 25, "AA" → 26. */
function indiceDaColuna(ref: string): number {
  let n = 0;
  for (const ch of ref.replace(/\d+$/, "").toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function valorDaCelula(attrs: string, corpo: string, compartilhados: string[]): string {
  const tipo = /\bt="([^"]+)"/.exec(attrs)?.[1];
  if (tipo === "inlineStr") return textoDosRuns(corpo);
  const [, v, fecho] = /<v>([\s\S]*?)(<\/v>|$)/.exec(corpo) ?? [];
  if (v === undefined || !fecho) return "";
  if (tipo === "s") return compartilhados[Number(v)] ?? "";
  if (tipo === "b") return v === "1" ? "TRUE" : "FALSE";
  if (tipo === "str" || tipo === "e" || tipo === "d") return decodificarXml(v);
  // A formula can have an empty cached value until its workbook is recalculated.
  if (v.trim() === "") return "";
  // Número: `String(Number(v))` desfaz o "1.1222333000181E+13" que alguns
  // geradores gravam para um CNPJ ou telefone digitado como número.
  const n = Number(v);
  return Number.isFinite(n) ? String(n) : v;
}

/** Descompacta só os arquivos pedidos, até `teto` bytes somados. `null` quando o zip não abre ou repete o nome de um deles. */
function abrirDoZip(bytes: ArrayBuffer, nomes: string[], teto: number): Map<string, string> | "grande" | null {
  const vistos = new Set<string>();
  let soma = 0;
  let recusa: "grande" | "repetido" | undefined;
  let arquivos: Record<string, Uint8Array>;
  try {
    arquivos = unzipSync(new Uint8Array(bytes), {
      filter: (f) => {
        if (recusa || !nomes.includes(f.name)) return false;
        if (vistos.has(f.name)) recusa = "repetido";
        else if ((soma += f.originalSize) > teto) recusa = "grande";
        vistos.add(f.name);
        return !recusa;
      },
    });
  } catch {
    return null;
  }
  if (recusa) return recusa === "grande" ? recusa : null;
  return new Map(Object.entries(arquivos).map(([nome, conteudo]) => [nome, strFromU8(conteudo)]));
}

function parseXlsx(bytes: ArrayBuffer, maxLinhas: number): Leitura {
  const indice = abrirDoZip(bytes, ["xl/workbook.xml", "xl/_rels/workbook.xml.rels"], XLSX_MAX_INDICE_BYTES);
  if (indice === "grande") return { ok: false, error: GRANDE_DEMAIS };
  const workbook = indice?.get("xl/workbook.xml");
  if (workbook === undefined) return { ok: false, error: ILEGIVEL };

  // A PRIMEIRA aba na ordem das abas, que não é necessariamente `sheet1.xml`.
  let rid: string | undefined;
  for (const m of workbook.matchAll(/<sheet\b[^>]*\br:id="([^"]+)"|<sheet\b[^>]*/g)) {
    rid = m[1];
    if (rid) break;
  }
  const rels = indice?.get("xl/_rels/workbook.xml.rels") ?? "";
  let alvo: string | undefined;
  for (const m of rels.matchAll(/<Relationship\b[^>]*(>|$)/g)) {
    if (m[1] && m[0].includes(`Id="${rid}"`)) alvo = /Target="([^"]+)"/.exec(m[0])?.[1];
  }
  const caminho = alvo ? `xl/${alvo.replace(/^\/?xl\//, "").replace(/^\//, "")}` : "xl/worksheets/sheet1.xml";
  const conteudo = abrirDoZip(bytes, [caminho, "xl/sharedStrings.xml"], XLSX_MAX_XML_BYTES);
  if (conteudo === "grande") return { ok: false, error: GRANDE_DEMAIS };
  if (conteudo === null) return { ok: false, error: ILEGIVEL };
  const aba = conteudo.get(caminho);
  if (aba === undefined) return { ok: false, error: "Planilha vazia." };

  const compartilhados: string[] = [];
  for (const m of (conteudo.get("xl/sharedStrings.xml") ?? "").matchAll(/<si>([\s\S]*?)(<\/si>|$)/g)) {
    if (m[2]) compartilhados.push(textoDosRuns(m[1] ?? ""));
  }

  const matriz: LinhaLida[] = [];
  let rowNumber = 0;
  let caracteres = 0;
  for (const [attrs, corpo] of elementos(aba, "row")) {
    // O XLSX pode omitir os registros das linhas em branco. O atributo r é o
    // índice na aba. Se estiver ausente, segue a sequência das linhas lidas.
    const declarado = Number(/(?:^|\s)r="(\d+)"/.exec(attrs)?.[1]);
    rowNumber = declarado > rowNumber && declarado <= XLSX_MAX_ROW_NUMBER ? declarado : rowNumber + 1;
    // A largura é a do cabeçalho: o que passa dela conta só para saber se a linha tem texto.
    const largura = matriz[0]?.cells.length ?? XLSX_MAX_COLUNAS;
    // Só as células com valor; a linha inteira é montada depois de se saber que ela tem texto.
    const valores = new Map<number, string>();
    let temTexto = false;
    let proxima = 0;
    for (const [attrs, conteudo] of elementos(corpo, "c")) {
      const ref = /\br="([A-Z]+\d*)"/i.exec(attrs)?.[1];
      const i = ref ? indiceDaColuna(ref) : proxima;
      if (i >= XLSX_MAX_COLUNAS) return { ok: false, error: ILEGIVEL };
      proxima = Math.max(proxima, i + 1);
      const valor = valorDaCelula(attrs, conteudo, compartilhados);
      caracteres += valor.length;
      if (caracteres > MAX_CARACTERES) return { ok: false, error: GRANDE_DEMAIS };
      if (!temTexto && valor.trim() !== "") temTexto = true;
      if (i >= largura) continue;
      valores.set(i, valor);
    }
    if (!temTexto) continue;
    // Cabeçalho + limite + 1: já dá para recusar pela quantidade de linhas.
    if (matriz.length > maxLinhas) return { ok: false, error: linhasDemais(maxLinhas) };
    if (matriz.length * largura > MAX_CELULAS) return { ok: false, error: GRANDE_DEMAIS };
    const cells = new Array<string>(matriz.length === 0 ? proxima : largura).fill("");
    for (const [i, valor] of valores) cells[i] = valor;
    matriz.push({ cells, rowNumber });
  }
  return matrizParaPlanilha(matriz, maxLinhas);
}
