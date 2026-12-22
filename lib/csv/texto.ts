/**
 * Texto de planilha, sem dependência de servidor — roda no navegador e na rota.
 *
 * Saiu de `lib/contacts/csv.ts` para que a tela possa DIVIDIR uma planilha
 * grande em lotes (`lib/csv/lotes.ts`) com a MESMA leitura que a rota faz:
 * mesma decisão de charset, mesmo parser RFC 4180, mesma numeração de linha.
 * `csv.ts` puxa `node:crypto` por `lib/webhooks/inbound`, e por isso não podia
 * ir ao bundle do cliente. `csv.ts` reexporta tudo daqui: nenhum chamador muda.
 */

/**
 * Os BYTES do upload viram texto — e o arquivo que não é texto é RECUSADO.
 *
 * `File.text()` decodifica sempre como UTF-8. O Excel em português exporta
 * cp1252 por padrão, e o desfecho dependia de onde estava o acento (issue #483):
 *
 *   acento nos DADOS      -> IMPORTAVA, com `nome = "A��o C�nica �"`
 *   acento no CABEÇALHO   -> 422 "Encontrei: C�digo, Produto, Pre�o, Marca."
 *
 * O segundo falha fechado e até é didático. O primeiro falha ABERTO: entra lixo
 * no catálogo sem um erro sequer, e é esse nome que o agente lê para o cliente.
 *
 * O desempate não é detecção de charset, é uma prova: `TextDecoder("utf-8")` só
 * produz U+FFFD quando o byte-stream NÃO é UTF-8 válido. Ausência de U+FFFD é
 * prova de que UTF-8 é a leitura certa.
 *
 * ⚠️ MAS A PRESENÇA NÃO É PROVA DO CONTRÁRIO, e a primeira versão disto tratava
 * como se fosse — a decisão era por ARQUIVO sobre um sinal por BYTE, sem
 * proporção. Um único byte inválido no meio de um arquivo perfeitamente UTF-8
 * (a aspa curva do Word, 0x92, sobra comum de copiar-colar) jogava as 500 linhas
 * boas para o `windows-1252`. Medido, com as funções deste arquivo:
 *
 *   arquivo limpo          → utf-8         "Ação" corretos=500  mojibake=  0
 *   + 1 byte 0x92 no meio  → windows-1252  "Ação" corretos=  0  mojibake=500
 *   antes deste arquivo    → "Ação" corretos=500, com U+FFFD=1
 *
 * Ou seja: no caminho do byte solto, a versão anterior a `file.text()` era
 * MELHOR — ela corrompia um caractere, não o arquivo. E o `upsert` por
 * `(organization_id, codigo)` sobrescreve os nomes bons que já estavam no
 * catálogo, com `erros: []` e 200 OK.
 *
 * A prova certa é a DENSIDADE, porque as duas causas ficam a três ordens de
 * grandeza de distância. Medido no mesmo texto de 500 linhas:
 *
 *   latin-1 de verdade (o que este arquivo conserta) → 1 U+FFFD a cada     5 bytes
 *   UTF-8 com 1 byte inválido                        → 1 U+FFFD a cada 11.392
 *   misto: 499 linhas UTF-8 + 1 linha latin-1        → 1 U+FFFD a cada  5.692
 *
 * `MAX_BYTES_POR_SUBSTITUICAO` fica no meio dessa distância, e é generoso de
 * propósito: errar para o lado do UTF-8 corrompe um caractere; errar para o
 * outro corrompe o arquivo inteiro. Os dois erros não custam o mesmo.
 *
 * O `windows-1252` "consegue" ler qualquer byte, então cair nele sem olhar o
 * resultado transformaria um .xlsx renomeado em 300 produtos de nome ilegível.
 * Por isso a segunda leitura é CONFERIDA: byte de controle (fora de TAB, CR e
 * LF) não aparece em CSV de verdade, e aí o arquivo é recusado com a mesma
 * instrução que a tela já dá.
 *
 * O que isto NÃO alcança, e está escrito para ninguém supor: o mojibake da
 * ORIGEM — "AÃ§Ã£o", UTF-8 já gravado como latin-1 pelo sistema que gerou a
 * planilha — é UTF-8 VÁLIDO, não tem U+FFFD nenhum, e passa limpo. É outro
 * defeito, com outra evidência.
 */
/**
 * A partir de quantos bytes por substituição o arquivo deixa de ser "latin-1" e
 * passa a ser "UTF-8 com um byte ruim".
 *
 * 100 fica entre as duas causas medidas (5 e 5.692 bytes por U+FFFD) com folga
 * de mais de uma ordem de grandeza para cada lado — não é um número escolhido
 * para caber num caso, é o meio de um vale largo.
 */
const MAX_BYTES_POR_SUBSTITUICAO = 100;

/** Ou o texto saiu legível, ou o arquivo não é texto. Não existe terceiro estado. */
export type BytesDecodificados = { texto: string } | { binario: true };

/**
 * A decisão de codificação deste repo, sobre os BYTES — uma só, para todo
 * arquivo que chega de fora.
 *
 * Quem chama: `decodificarCsv` (as três rotas de importação de planilha, #483)
 * e o extrator de Markdown do acervo de conhecimento
 * (`lib/ai/rag/extractors/markdown.ts`, #531). O segundo fazia
 * `buffer.toString("utf8")` e o `.txt` que o Bloco de Notas salva em cp1252 —
 * padrão de quem monta base de conhecimento no Windows — entrava com mojibake
 * na base que o agente lê para o cliente. Duas regras de charset aqui seriam
 * duas respostas para a mesma pergunta, e a que ninguém lembrar de atualizar é
 * a que envelhece.
 *
 * Devolve `{ binario: true }` — o `.xlsx` renomeado, o UTF-16 com acento — em
 * vez de texto de aparência plausível: quem traduz isso na frase da tela é o
 * chamador, que sabe o que a pessoa pediu.
 *
 * ⚠️ O que isto NÃO alcança, e vale para os dois chamadores: UTF-16 só de ASCII
 * (sem acento, com um NUL entre cada letra) é UTF-8 VÁLIDO, não produz U+FFFD
 * nenhum e passa como texto — a recusa só pega o UTF-16 que tem byte alto. O
 * mojibake da ORIGEM ("AÃ§Ã£o" já gravado por quem gerou o arquivo) também
 * passa, porque também é UTF-8 válido. São outros defeitos, com outra prova.
 */
export function decodificarBytesDeTexto(bytes: ArrayBuffer | Uint8Array): BytesDecodificados {
  const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);

  const utf8 = new TextDecoder("utf-8").decode(buf);
  const substituicoes = (utf8.match(/\uFFFD/g) ?? []).length;
  // Sem nenhuma: UTF-8 válido, e a prova é completa.
  if (substituicoes === 0) return { texto: semBom(utf8) };
  // Com poucas: é UTF-8 com sujeira pontual, não outro charset. Trocar de
  // decoder aqui estragaria o arquivo inteiro para consertar um caractere.
  if (buf.byteLength / substituicoes > MAX_BYTES_POR_SUBSTITUICAO) {
    return { texto: semBom(utf8) };
  }

  const latin = new TextDecoder("windows-1252").decode(buf);
  // eslint-disable-next-line no-control-regex -- é exatamente o que se procura
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(latin)) return { binario: true };
  return { texto: semBom(latin) };
}

/** O BOM vira caractere invisível no primeiro cabeçalho e cria coluna fantasma. */
function semBom(texto: string): string {
  return texto.charCodeAt(0) === 0xfeff ? texto.slice(1) : texto;
}

/** Teto de bytes de UMA requisição de importação — a rota recusa acima disto. */
export const CSV_MAX_BYTES = 5 * 1024 * 1024;

/**
 * Teto de linhas de dados por REQUISIÇÃO (protege o round-trip do handler: cada
 * linha custa vários statements). Não é teto da planilha: a tela divide arquivos
 * maiores em lotes deste tamanho (`lib/csv/lotes.ts`).
 */
export const CSV_MAX_DATA_ROWS = 500;

const DELIMITERS = [",", ";", "\t"] as const;

/** Numera os registros antes de descartar os vazios. Uma quebra entre aspas pertence à célula. */
export function parseCsvComLinhas(raw: string): { cells: string[]; rowNumber: number }[] {
  return parseCsvComEstado(raw).linhas;
}

/** Check before batching, which would silently close the quote around the missing rows. */
export function lerCsvDeImportacao(raw: string) {
  const csv = parseCsvComEstado(raw);
  if (csv.aspasAbertas) {
    return { erro: "O CSV terminou com aspas abertas. Feche as aspas do campo e tente novamente." };
  }
  return { linhas: csv.linhas };
}

/** A catalog feed needs to know if the last field swallowed subsequent records. */
export function parseCsvComEstado(raw: string) {
  const text = raw.replace(/^\uFEFF/, "");
  const delimiter = detectDelimiter(text);

  const rows: { cells: string[]; rowNumber: number }[] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let rowNumber = 1;
  let i = 0;

  while (i < text.length) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      field += ch;
      i += 1;
      continue;
    }
    if (ch === '"' && field === "") {
      inQuotes = true;
      i += 1;
      continue;
    }
    if (ch === delimiter) {
      row.push(field);
      field = "";
      i += 1;
      continue;
    }
    if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      row.push(field);
      rows.push({ cells: row, rowNumber });
      // Um REGISTRO por número, como a linha que o Excel mostra: a quebra entre
      // aspas fica dentro da célula e não avança a contagem.
      rowNumber += 1;
      row = [];
      field = "";
      i += 1;
      continue;
    }
    field += ch;
    i += 1;
  }
  // Última linha sem quebra final ainda precisa entrar.
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push({ cells: row, rowNumber });
  }
  return {
    linhas: rows.filter(({ cells }) => !(cells.length === 1 && cells[0] === "")),
    aspasAbertas: inQuotes,
  };
}

function detectDelimiter(text: string): string {
  // Skip empty lines only for detection. Parsing the original text preserves row numbers.
  const firstLine = text.match(/[^\r\n]+/)?.[0] ?? "";
  let best: string = DELIMITERS[0];
  let bestCount = -1;
  for (const d of DELIMITERS) {
    // Conta apenas fora de aspas — vírgula dentro de "Silva, Maria" não é delimitador.
    let count = 0;
    let inQuotes = false;
    for (const ch of firstLine) {
      if (ch === '"') inQuotes = !inQuotes;
      else if (ch === d && !inQuotes) count += 1;
    }
    if (count > bestCount) {
      best = d;
      bestCount = count;
    }
  }
  return best;
}
