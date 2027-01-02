/**
 * Extração determinística de promessas estruturadas PT-BR + validação contra a
 * tabela versionada da org (F4-01; blueprint 6.5). SEM LLM: a camada semântica
 * de texto livre ("faço de graça", "a gente resolve") é da F4-02 — aqui só o que
 * casa regex de valor estruturado.
 *
 * ponytail: a heurística cobre os formatos comuns de moeda/percentual/parcelamento
 * PT-BR (R$ 1 / R$1 / R$ 1.497,00 / N real(is) / N% / N por cento / Nx / N vezes).
 * Texto livre ambíguo e formatos exóticos (moeda por extenso, "metade do preço") são
 * o teto conhecido → cobertos pela camada semântica F4-02, não aqui. Conservador de
 * propósito: só dispara em valor claramente estruturado (evita falso-positivo tipo
 * "temos 500 clientes" — sem R$/reais não vira preço).
 *
 * Euro (`49 €`, `€ 49`, `1 497,00 €`, `49 euros`) entra pelo mesmo critério:
 * sem ele, a trava ficava cega para toda organização que cobra em euro — o
 * agente podia prometer `1 €` e nada vetava.
 *
 * Sol peruano (`S/ 249.90`, `S/. 249.90`, `PEN99`, `99 soles`, `1,50 S/`) SÓ
 * quando o sol é a moeda da ORGANIZAÇÃO (`moedaDaOrg`, de `organizations.currency`).
 * Os sinais dele colidem com texto comum de quem cobra em real: `s/ 12` é "sem
 * número" num endereço, `/s/` está em URL, "Sol de Janeiro" é marca, `PEN 32GB` é
 * pen drive. Lidos em toda organização, vetariam a base brasileira inteira.
 * Na organização em PEN, o número ao lado do sinal é lido INTEIRO em qualquer
 * convenção (`S/ 1,50`, `S/ 1.234,50`) por `parseReaisToCents(…, 'PEN')`.
 * Por extenso ("noventa y nueve soles") não é lido, como "noventa e nove reais".
 *
 * Dólar, peso mexicano e kwanza pelo mesmo critério do sol: SÓ na organização
 * daquela moeda. O `$` aparece em muito texto que não é preço (template `${x}`,
 * senha, URL, o `R$` do real), e `$` sozinho é dólar numa org e peso na outra.
 * Na org em USD: `$`, `US$`, `USD` e "dólares". Na org em MXN: `$`, `MX$`, `MXN` e
 * "pesos". Na org em AOA: `Kz`, `AOA` e "kwanzas", com o milhar por espaço
 * (`1 234,50 Kz`, como o `Intl` de pt-AO escreve).
 *
 * As moedas da América hispânica (ARS, BOB, CRC, DOP, GTQ, HNL, NIO, UYU) idem: `$` e
 * "pesos" na org em ARS, DOP e UYU (com `RD$` e `$U`), `Bs`, `₡`, `Q`, `L`/`Lps` e `C$`
 * cada um na sua. `Q1` é trimestre e `L` é tamanho de roupa: fora da org daquela moeda,
 * nenhum deles é preço.
 *
 * `k`, `mil` e milhão multiplicam em toda moeda, o `R$` incluído: "R$ 2k" é
 * R$ 2.000, não R$ 2 — lido mil vezes menor, o preço legítimo virava veto.
 */

import { formatCents, parseReaisToCents } from '@/lib/money';

/**
 * `unreadable`: numeral de compatibilidade (sobrescrito, fração, circulado, romano) numa mensagem
 * com marcador de preço, desconto ou parcela. Não há leitura segura, e a trava falha fechado.
 */
export type PromiseKind = 'price' | 'discount' | 'installments' | 'unreadable';

export interface DetectedPromise {
  kind: PromiseKind;
  /** preço em centavos; desconto em %; parcelamento em nº de parcelas; `unreadable`, 0. */
  value: number;
  /** Moeda que o PRÓPRIO texto escreveu, para o veto responder nela. Ausente = real. */
  moeda?: 'EUR' | 'PEN' | 'UAH' | MoedaLidaSoNaOrg;
}

export interface PromiseDecision {
  allow: boolean;
  code?: string;
  /** erro instrutivo pt-br que volta AO MODELO (o quê foi vetado + o que fazer). */
  reason?: string;
  /** detectado vs permitido para o trace de auditoria (números, nunca o corpo — sem PII). */
  detail?: Record<string, string | number>;
}

// Número monetário BR: "1", "500", "1,00", "1.497,00" (milhar '.', decimal ','). O
// grupo aceita com ou sem centavos e com ou sem separador de milhar. Uma casa decimal
// também ("R$ 1,2 milhão", "R$ 1,5"); três não ("1,234" segue lido como 1).
const MONEY = '(\\d{1,3}(?:\\.\\d{3})+(?:,\\d{1,2}(?!\\d))?|\\d+(?:,\\d{1,2}(?!\\d))?)';
// O multiplicador colado ou a UM espaço do número, na MESMA linha: "2k", "5 mil", "1,2 milhão",
// "2 millones". Seguido de letra, dígito ou hífen não é multiplicador ("R$ 2 kits", "5 milímetros",
// "R$ 1 mil-folhas", "$2 k-pop"). Quebra de
// linha não junta: em "R$ 1\nmil clientes" o "mil" é de outra frase, e multiplicá-lo tirava
// do veto um preço de R$ 1. Os três espaços são os que o `Intl` escreve (comum, nbsp, fino).
const MULT = '([\\u0020\\u00a0\\u202f]?(?:[Mm]ilh(?:ões|oes|ão|ao)|[Mm]ill(?:ones|ón|on)|[Mm]il|[Kk])(?![\\p{L}\\p{N}-]))?';
// O turco conta o milhar em "bin" e o milhão em "milyon" ("2 bin TL"); só a org em lira os lê.
const MULTIPLICADOR_TR = '[Mm][İIi][Ll][Yy][Oo][Nn]|[Bb][İIi][Nn]|[Kk]';
const MULT_TR = `([\\u0020\\u00a0\\u202f]?(?:${MULTIPLICADOR_TR})(?![\\p{L}\\p{N}-]))?`;
// O que se conta depois de um preço em lira: parcela, unidade, prazo.
const PARCELA_TR = '[Tt][Aa][Kk][Ss][İIi](?:[Tt]\\p{L}*|[Dd][Eeİi])';
const CONTAGEM_TR = '[Aa][Dd][Ee][Tt]|[Gg][Üü][Nn]|[Aa][Yy]|[Yy][Iıİi][Ll]|[Hh][Aa][Ff][Tt][Aa]|[Ss][Aa][Aa][Tt]|[Kk][İIi][Şş][İIi]';
const fator = (mult: string | undefined): number => (!mult ? 1 : /m[iİ]l[hly]/i.test(mult) ? 1_000_000 : 1000);
const RE_PRICE_RS = new RegExp(`R\\$(?:\\s|\\p{Extended_Pictographic}|\\uFE0F|\\u200D)*${MONEY}${MULT}`, 'giu');
const RE_PRICE_REAIS = new RegExp(`${MONEY}${MULT}\\s*(?:reais|real)\\b`, 'giu');
// Número monetário europeu: o milhar também vem por ESPAÇO (`1 497,00 €`, com o
// espaço fino que o `Intl` de pt-PT/fr-FR escreve). Sem isso, o sufixo casaria
// só `497,00` — o preço lido mil vezes menor viraria veto de um valor legítimo.
// O lookbehind impede COMEÇAR no meio de um número (`49.90 €` não vira `90 €`)
// e o lookahead impede PARAR no meio (`€49.90` não vira `€49`, `€1,234.56` — a
// convenção irlandesa — não vira `€1,23`): o que o detector não lê inteiro, ele
// não lê.
const MONEY_EU =
  '(?<![\\d.,])(\\d{1,3}(?:[.\\u0020\\u00a0\\u202f]\\d{3})+(?:,\\d{2})?|\\d+(?:,\\d{2})?)(?![.,\\u0020\\u00a0\\u202f]?\\d)';
const RE_PRICE_EUR_PREFIX = new RegExp(`€\\s*${MONEY_EU}`, 'gi');
const RE_PRICE_EUR_SUFFIX = new RegExp(`${MONEY_EU}\\s*(?:€|euros?\\b|EUR\\b)`, 'gi');
// O token numérico inteiro, que `parseReaisToCents(…, 'PEN')` desambigua, e o grupo 2 é o
// multiplicador ("S/ 2k", "5 mil soles"). As bordas olham LETRA ou DÍGITO (`\p{L}\p{N}`),
// nunca `\w`: o `_` do itálico do WhatsApp ("_S/ 1,50_") não pode esconder o preço.
//   - Antes de `S/` e `PEN`: nem letra, nem dígito, nem `/` (URL: `loja.pe/s/12345`).
//     O ponto não barra: "Total.S/ 1,50" é preço.
//   - Depois do número, letra colada só barra o código `PEN` ("PEN 32GB" é pen drive); em
//     `S/`, o que vem colado é unidade ("S/ 1,50c/u", "S/1,50x2") e o preço vale.
//   - `PEN` e `SOL` só maiúsculos: "pen drive" não é moeda.
const RE_PRICE_PEN_SIMBOLO = /(?<![\p{L}\p{N}/])[Ss]\s?\/\.?\s*(\d[\d.,]*\d|\d)([\u0020\u00a0\u202f]?(?:mil|k)(?![\p{L}\p{N}-]))?/gu;
const RE_PRICE_PEN_CODIGO =
  /(?<![\p{L}\p{N}/])PEN\s*(\d[\d.,]*\d|\d)(?:([\u0020\u00a0\u202f]?(?:mil|k))(?![\p{L}\p{N}-])|(?![\d.,]*\p{L}))/gu;
const RE_PRICE_PEN_SUFFIX =
  /(?<![\p{L}\p{N}.,])(\d[\d.,]*\d|\d)([\u0020\u00a0\u202f]?(?:mil|k))?\s*(?:(?:(?:[Nn]uevos|NUEVOS)\s+)?(?:[Ss]ol(?:es)?|SOL(?:ES)?)|PEN)(?![\p{L}\p{N}])|(?<![\p{L}\p{N}.,])(\d[\d.,]*\d|\d)\s*[Ss]\s?\/\.?/gu;
// Dólar, peso mexicano e kwanza: só na org daquela moeda (ver o cabeçalho). Bordas:
//   - Um veto só pede reescrita: o falso positivo é barato, o escape é o risco real. Na
//     dúvida, a trava registra o preço.
//   - Antes de um CÓDIGO (`USD`, `MN`, `Kz`…): nem letra nem dígito ("BUSD 5" não é dólar).
//   - Antes do `$` sozinho, qualquer coisa ("Custa$5", "2x$10", "total=$5", "Pa$$123"),
//     exceto o código de OUTRA moeda colado e inteiro: `R$` é real, `US$` não é peso e `MX$`
//     não é dólar. "R $5", "c/u $5" e "Bar$5" são lidos.
//     Por isso `US$`, `U$`, `USD$`, `MX$` e `MN$` da própria org não precisam de regra: o `$`
//     deles é lido.
//   - A URL é lida duas vezes: no texto inteiro e no texto sem ela. Vale a leitura que
//     achar preço; a URL colada ao preço ("$5,https://x.co", "[$5](https://x.co)") não o esconde.
//   - Entre o sinal e o número, espaço ou emoji ("$ 💵 1.50"); o decimal sem zero à
//     esquerda ("$.50") também é número.
//   - Depois do número, letra colada barra ("$123abc" é senha), exceto o multiplicador. O
//     código ISO colado ("$1.00USD") é lido pela regex do sufixo.
//   - Código ISO e `Kz` em maiúscula ou minúscula ("usd 1.50", "1,50 kz"): ao lado de um
//     número, na org daquela moeda, não há outra leitura.
//   - "pesos", `MN` e `M.N.` são lidos na org em MXN. O peso de academia ("Levanta 5 pesos") e o
//     `$1` da regex ("Use $1 na substituição") são falsos positivos aceitos.
const SEP = '(?:\\s|\\p{Extended_Pictographic}|\\uFE0F|\\u200D)*';
const NUMERO = '\\d[\\d.,]*\\d|\\d';
const NUMERO_OU_FRACAO = `${NUMERO}|\\.\\d{1,2}(?!\\d)`;
const NUMERO_COM_MILHAR_POR_ESPACO = `\\d{1,3}(?:[\\u0020\\u00a0\\u202f]\\d{3})+(?:,\\d+)?|${NUMERO}`;
/** "usd" → "[Uu][Ss][Dd]": caixa livre só no trecho de letras, nunca dentro de um escape. */
const caixaLivre = (codigos: string): string =>
  codigos.replace(/\p{L}/gu, (c) => `[${c.toUpperCase()}${c.toLowerCase()}]`);
/** Código de moeda: nem letra nem dígito antes. */
const codigo = (codigos: string): string => `(?<![\\p{L}\\p{N}])(?:${codigos})`;
/**
 * O `$` sozinho, exceto quando é o `$` do código de outra moeda: o código COLADO ao `$` e
 * inteiro (`R$`, `US$`, `MX$`). Com espaço ("R $5", "c/u $5") ou dentro de palavra ("Bar$5"),
 * o `$` é lido.
 */
const cifraSemCodigo = (outros: string): string =>
  `(?<!(?<![\\p{L}\\p{N}])(?:${caixaLivre(outros)}))\\$`;
const precosDaOrg = (antes: string, depois: string, numero: string, mult = MULT): RegExp[] => [
  new RegExp(
    `(?:${antes})${SEP}(${numero})(?:${mult.slice(0, -1)}|(?![.,]?\\p{N}|\\p{L}))`,
    'gu',
  ),
  new RegExp(
    `(?<![\\p{L}\\p{N}.,]|\\p{N}[\\u0020\\u00a0\\u202f])(${numero})${mult}\\s*(?:${depois})(?![\\p{L}\\p{N}])`,
    'gu',
  ),
];
// Na conversa a lira se escreve também por extenso e flexionada ("500 lira", "500 liraya",
// "500 Türk lirası") e no formato de etiqueta ("500,-TL").
// ponytail: valor por extenso ("beş yüz TL") não é lido, como em nenhuma outra moeda; e em
// "2 bin 500 TL" só o último grupo é lido, o que erra para VETAR.
const SINAL_TR = `(?:₺|${caixaLivre('TL|TRY')})`;
// Um número solto logo antes do sinal ("1.250 TL", "2 BİN TL", "500,-TL"). "S24" não é. A
// gramática do multiplicador e do espaço é a do leitor de sufixo: o que ele consome, isto vê.
const NUMERO_ANTES_TR = `(?<=(?<![\\p{L}\\p{N}.,])(?:${NUMERO})(?:[\\u0020\\u00a0\\u202f]?(?:${MULTIPLICADOR_TR})|[.,]-)?\\s*)`;
const sinalTrComoPrefixo = (ignorar: string): string =>
  `(?!${NUMERO_ANTES_TR}(?:${ignorar}))(?:₺|${codigo(caixaLivre('TL|TRY'))})`;
// Na mensagem que a trava julga, e no que o cliente escreve, a dúvida lê os dois números. O de
// depois só é ignorado quando vem separado e é contagem de parcela ("1.000 TL 3 taksit"), ou de
// unidade e prazo depois de TL/TRY ("500 TL 2 adet"). O ₺ vem tanto antes como depois do valor:
// em "Model 2024 ₺ 1 adet" o 1 é lido.
const SINAL_TR_NA_DUVIDA = sinalTrComoPrefixo(
  `(?:${SINAL_TR}\\s+\\d{1,3}\\s*(?:${PARCELA_TR})|${caixaLivre('TL|TRY')}\\s+\\d{1,3}\\s*(?:${CONTAGEM_TR}))(?!\\p{L})`,
);
// No texto da EMPRESA, que dá lastro, o sinal já usado pelo número anterior não vale de novo:
// "Halı 1.250 TL 80 cm" não autoriza 80 TL.
const SINAL_TR_DA_EMPRESA = sinalTrComoPrefixo(`${SINAL_TR}(?!\\p{N})`);
const precosEmLira = (antes: string): RegExp[] =>
  precosDaOrg(
    antes,
    `(?:[.,]-\\s*)?(?:${SINAL_TR}|(?:[Tt][Üü][Rr][Kk]\\s+)?[Ll][İIi][Rr][Aa]\\p{L}*)`,
    NUMERO_COM_MILHAR_POR_ESPACO,
    MULT_TR,
  );
const RE_PRICE_TRY_DA_EMPRESA = precosEmLira(SINAL_TR_DA_EMPRESA);
const RE_PRICE_DA_ORG = {
  USD: precosDaOrg(
    `${codigo(caixaLivre('USD'))}|${cifraSemCodigo('MXN|MX|MN|R')}`,
    `${caixaLivre('USD')}|[Dd][óo]lar(?:es)?|[Dd]ollars?`,
    NUMERO_OU_FRACAO,
  ),
  MXN: precosDaOrg(
    // `MN` e `M.N.` só maiúsculos: "15 mn" é minuto.
    `${codigo(`${caixaLivre('MXN')}|MN`)}|${cifraSemCodigo('USD|US|U|R')}`,
    `${caixaLivre('MXN')}|MN|M\\.N\\.|[Pp]esos?`,
    NUMERO_OU_FRACAO,
  ),
  // O milhar do kwanza é ESPAÇO ("1 234,50 Kz"): sem ele, lia-se 234,50.
  AOA: precosDaOrg(
    codigo(`${caixaLivre('Kz')}|${caixaLivre('AOA')}`),
    `${caixaLivre('Kz')}|${caixaLivre('AOA')}|[Kk]wanzas?`,
    NUMERO_COM_MILHAR_POR_ESPACO,
  ),
  ARS: precosDaOrg(
    `${codigo(caixaLivre('ARS'))}|${cifraSemCodigo('USD|US|U|R')}`,
    `${caixaLivre('ARS')}|[Pp]esos?`,
    NUMERO_OU_FRACAO,
  ),
  // "$U 500" e "U$ 500" são coisas opostas no Uruguai: peso e dólar.
  UYU: precosDaOrg(
    `${codigo(caixaLivre('UYU'))}|${cifraSemCodigo('USD|US|U|R')}[Uu]?`,
    `${caixaLivre('UYU')}|[Pp]esos?`,
    NUMERO_OU_FRACAO,
  ),
  DOP: precosDaOrg(
    `${codigo(caixaLivre('DOP'))}|${cifraSemCodigo('USD|US|U|R')}`,
    `${caixaLivre('DOP')}|[Pp]esos?`,
    NUMERO_OU_FRACAO,
  ),
  BOB: precosDaOrg(
    `${codigo(`${caixaLivre('BOB')}|${caixaLivre('Bs')}\\.?`)}`,
    `${caixaLivre('BOB')}|${caixaLivre('Bs')}|[Bb]olivianos?`,
    NUMERO,
  ),
  // O `Intl` de es-CR escreve o milhar por ESPAÇO ("₡1 234,50"), como o kwanza.
  CRC: precosDaOrg(
    `₡|${codigo(caixaLivre('CRC'))}`,
    `₡|${caixaLivre('CRC')}|[Cc]ol[óo]n(?:es)?`,
    NUMERO_COM_MILHAR_POR_ESPACO,
  ),
  // `Q`, `L` e `C$` só maiúsculos: "q 5" é o "que" abreviado e "5 l" é litro.
  GTQ: precosDaOrg(codigo(`${caixaLivre('GTQ')}|Q\\.?`), `${caixaLivre('GTQ')}|[Qq]uetzal(?:es)?`, NUMERO),
  HNL: precosDaOrg(
    codigo(`${caixaLivre('HNL')}|${caixaLivre('Lps')}\\.?|L\\.?`),
    `${caixaLivre('HNL')}|${caixaLivre('Lps')}|[Ll]empiras?`,
    NUMERO,
  ),
  NIO: precosDaOrg(codigo(`${caixaLivre('NIO')}|C\\$`), `${caixaLivre('NIO')}|[Cc][óo]rdobas?`, NUMERO),
  TRY: precosEmLira(SINAL_TR_NA_DUVIDA),
};
// Hryvnia, só na org em UAH: "1500 грн", "1 500 ₴", "450 гривень", "₴450", "2 тис. грн". O
// milhar é espaço. Numa faixa ("від 500 до 700 грн") as duas pontas são preço: o piso vale
// para a de baixo.
const NUMERO_UAH = `\\d{1,3}(?:[\\u0020\\u00a0\\u202f]\\d{3})+(?:[.,]\\d{1,2}(?!\\d))?|${NUMERO}`;
const MULT_UAH = '(?:\\s?(тис(?:яч[аі]?|\\.)?|[кk](?!\\p{L})))?';
// Pela raiz: "гривня" flexiona ("1 гривню", "5 гривнями"); o genitivo plural "гривень" tem
// a vogal no meio e não começa por "гривн".
const SINAL_UAH = '(?:грн|гривень|гривн\\p{L}*|₴|[Uu][Aa][Hh])(?![\\p{L}\\p{N}])';
const RE_PRICE_UAH: readonly RegExp[] = [
  new RegExp(`(?<![\\p{L}\\p{N}.,])(${NUMERO_UAH})${MULT_UAH}\\s*${SINAL_UAH}`, 'giu'),
  new RegExp(
    `(?<![\\p{L}\\p{N}.,])(${NUMERO_UAH})${MULT_UAH}(?=\\s*(?:до|[-–—])\\s*(?:${NUMERO_UAH})${MULT_UAH}\\s*${SINAL_UAH})`,
    'giu',
  ),
  new RegExp(`(?<![\\p{L}\\p{N}])(?:₴|грн\\.?|UAH)\\s?(${NUMERO_UAH})${MULT_UAH}(?![\\p{L}\\p{N}])`, 'giu'),
];
export type MoedaLidaSoNaOrg = keyof typeof RE_PRICE_DA_ORG;
/** A moeda cujo preço só é lido na organização que a usa (o sol tem leitor próprio). */
export const ehLidaSoNaOrg = (moeda: string | undefined): moeda is MoedaLidaSoNaOrg =>
  moeda !== undefined && Object.hasOwn(RE_PRICE_DA_ORG, moeda);
/**
 * O sinal da moeda como marcador de promessa ao lado de um numeral que a trava não lê ("Q Ⅻ").
 * Por org, como a leitura: em português "Bob" é nome e "L" é tamanho.
 */
const MARCADOR_DA_ORG: Partial<Record<MoedaLidaSoNaOrg, RegExp>> = {
  ARS: /(?<!\p{L})ars(?!\p{L})/iu,
  UYU: /(?<!\p{L})uyu(?!\p{L})/iu,
  DOP: /(?<!\p{L})dop(?!\p{L})/iu,
  BOB: /(?<!\p{L})(?:bob|bs|bolivianos?)(?!\p{L})/iu,
  CRC: /₡|(?<!\p{L})(?:crc|col[óo]n(?:es)?)(?!\p{L})/iu,
  GTQ: /(?<!\p{L})(?:Q|gtq|GTQ|[Qq]uetzal(?:es)?)(?!\p{L})/u,
  HNL: /(?<!\p{L})(?:L|[Ll]ps|LPS|hnl|HNL|[Ll]empiras?)(?!\p{L})/u,
  NIO: /(?<!\p{L})(?:nio|c[óo]rdobas?)(?!\p{L})/iu,
  TRY: /₺|(?<!\p{L})(?:tl|try|l[iİ]ra\p{L}*)(?!\p{L})/iu,
};
// Centavos por extenso ou `¢` ("99¢", "99 cents", "50 centavos", "50 centésimos" no Uruguai): o
// número já é o valor em centavos.
const RE_CENTAVOS = /(?<![\p{L}\p{N}.,])(\d+)[   ]?(?:¢|[Cc]ents?|[Cc]entavos?|[Cc][ée]nt[ei]simos?|[Cc][ée]ntimos?|[Kk]uru[şŞ]\p{L}*)(?![\p{L}\p{N}])/gu;
// Desconto: exige a palavra "desconto"/"off" adjacente ao percentual (conservador —
// "100% satisfação" não é desconto).
const RE_DISCOUNT_PREFIX = /desconto\s+(?:de\s+)?(\d{1,3})\s*(?:%|por\s*cento)/gi;
const RE_DISCOUNT_SUFFIX = /(\d{1,3})\s*(?:%|por\s*cento)\s*(?:de\s+)?(?:desconto|off)/gi;
// ucraniano: "знижку 30%" / "30% знижки". Entre a palavra e o número vale o espaço (quebra de
// linha inclusive, "знижку на\n90%") ou um trecho curto ("знижка до 50%", "знижка: 50%",
// "знижка становить 50%"), sem dígito e sem fim de frase ou vírgula: "Знижки немає, 100%
// передоплата" não é desconto. A flexão tem teto (`\p{L}{0,6}` cobre "знижками"): sem ele, o
// custo em texto longo deixa de ser linear.
const RE_DISCOUNT_UK_PREFIX =
  /знижк\p{L}{0,6}(?:\s+(?:(?:у|в|на)\s+)?|[^\d.,;!?\n]{1,20})(\d{1,3})\s*(?:%|відсотк\p{L}*)/giu;
const RE_DISCOUNT_UK_SUFFIX = /(\d{1,3})\s*(?:%|відсотк\p{L}*)\s+знижк/giu;
// turco: o sinal vem ANTES do número ("%30 indirim", "yüzde 30 iskonto") e a palavra pode vir
// dos dois lados ("indirim oranı %30"). Antes da palavra cabem até dois qualificadores
// ("%40 sezon indirimi", "%30'a varan büyük indirim"). Na ordem palavra → número vale a régua
// do ucraniano: sem dígito, vírgula ou fim de frase no meio ("İndirim yok, %100 pamuk" não é
// desconto), e sem "KDV", que é o imposto ("İndirimli fiyata KDV %20 dahil").
const INDIRIM = '(?:[iİ]nd[iİ]r[iİ]m|[iİ]skonto)';
const NUMERO_PCT = '(\\d{1,3}(?:[.,]\\d{1,2})?)';
const PCT_TR = `(?:%|yüzde)\\s*${NUMERO_PCT}`;
const RE_DISCOUNT_TR: readonly RegExp[] = [
  new RegExp(`(?<!KDV\\s{0,3})${PCT_TR}(?:['’]\\p{L}{1,6})?(?:\\s+\\p{L}{1,10}){0,2}?\\s+${INDIRIM}`, 'giu'),
  new RegExp(`(?<![\\d.,])${NUMERO_PCT}\\s*%(?:['’]\\p{L}{1,6})?\\s+${INDIRIM}`, 'giu'),
  new RegExp(`${INDIRIM}\\p{L}{0,8}(?:(?!KDV)[^\\d.,;!?\\n%]){0,20}${PCT_TR}`, 'giu'),
];
// turco: "12 taksit", "12 takside", "12 aya varan vade farksız taksit". "1. taksit" é a
// primeira parcela (o ponto separa) e "taksiden" é táxi.
const RE_INSTALLMENTS_TR =
  /(?<![\p{L}\p{N}.,])(\d{1,3})(?:['’]\p{L}{1,4}|\s*x)?\s*(?:ay(?:a|lık)?\s+)?(?:(?:varan|kadar|boyunca|vadeli|vade\s+farksız|faizsiz|sıfır\s+faizli|peşin\s+fiyatına|eşit|aylık|adet)\s+){0,3}taks[iİ](?:t|d[eiİ](?!\p{L}))/giu;
// Parcelamento REAL: exige contexto de PAGAMENTO adjacente ao "Nx"/"N vezes" — mesmo
// rigor do desconto (que exige "desconto"/"off"). Sem o contexto, "10x mais rápido" /
// "3x crescimento" são copy de marketing, NÃO parcela (evita falso-positivo). Dois lados:
//   PREFIX  — "parcelado em 12x", "dividido em 12x", "em 12x", "em até 12x";
//   SUFFIX  — "12x sem juros", "12x de R$ 50", "12x no cartão/boleto", "12x iguais".
const RE_INSTALLMENTS_PREFIX =
  /\b(?:parcel\w*|dividid\w*\s+em|em(?:\s+at[ée])?)\s+(\d{1,3})\s*(?:x\b|vezes\b)/gi;
const RE_INSTALLMENTS_SUFFIX =
  /(\d{1,3})\s*(?:x\b|vezes\b)\s+(?:sem\s+juros|de\s*R\$|no\s+(?:cart[ãa]o|boleto)|iguais)/gi;

/** "1.497,00" → 149700 centavos; "1 497,00" → 149700; "1" → 100; "500" → 50000. */
function moneyToCents(raw: string): number {
  const normalized = raw.replace(/[.\s]/g, '').replace(',', '.');
  return Math.round(parseFloat(normalized) * 100);
}

function collect(re: RegExp, text: string, map: (m: RegExpExecArray) => number): number[] {
  const out: number[] = [];
  re.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) out.push(map(m));
  return out;
}

/** Dígito decimal de qualquer escrita, pelo VALOR: o Unicode codifica cada escrita em blocos
 * contíguos de 10, do 0 ao 9 ("٥" → "5"). O NFKC não converte o arábico-índico. */
const DIGITO_DECIMAL = /\p{Nd}/u;
function digitoAscii(d: string): string {
  const cp = d.codePointAt(0) ?? 0;
  let antes = 0;
  while (DIGITO_DECIMAL.test(String.fromCodePoint(cp - antes - 1))) antes += 1;
  return String(antes % 10);
}
// Numeral especial numa mensagem que fala de preço, desconto ou parcela: não há leitura segura,
// em posição nenhuma. A trava não mede adjacência (espaço, tab e quebra de linha a enganavam):
// basta os dois na mesma mensagem. A única exceção é a potência de unidade ("50 m²").
// ponytail: nota de rodapé ou potência em mensagem comercial veta; a reescrita sem ela passa.
// Especial pelo EFEITO, não pela categoria: `\p{No}` (sobrescrito, fração, circulado), `\p{Nl}`
// (romano) e todo caractere que não é dígito decimal mas que o NFKC transforma em dígito (o
// telegráfico "㍘" vira "0点", e "R$ 5㏴" viraria R$ 521).
const NUMERAL_POR_CATEGORIA = /[\p{No}\p{Nl}]/u;
const DIGITO_ASCII = /[0-9]/;
const ehNumeralEspecial = (c: string): boolean =>
  NUMERAL_POR_CATEGORIA.test(c) || (!DIGITO_DECIMAL.test(c) && DIGITO_ASCII.test(c.normalize('NFKC')));
// Marca combinante num dígito ("5̅", traço, mácron) é ambígua: "49̅%" pode ser 49,999…%. O seletor de
// variação e o keycap do emoji ("5️⃣") não mudam o número e não contam.
const MARCA_EM_DIGITO = /\p{Nd}[\ufe00-\ufe0f\u20e3]*(?![\ufe00-\ufe0f\u20e3])\p{M}/u;
// Emoji que é número: "🔟" vale 10 e "💯" vale 100. Colado a outro dígito ou a outro deles
// ("1🔟", "💯5", "🔟🔟") não tem leitura segura. "Colado" é medido no texto já sem marcas (ver
// `semMarcas`): qualquer marca no meio ("🔟̅5") sai antes. O keycap de `#` e `*` ("#️⃣5"), com
// qualquer marca entre eles, não é número nenhum.
const VALOR_DO_EMOJI: Readonly<Record<string, string>> = { '🔟': '10', '💯': '100' };
const EMOJI_NUMERO = /[\u{1F51F}\u{1F4AF}]/gu;
// Colado inclui o que fica entre eles sem dizer nada: espaço, outro pictograma, `.` e `,` ("R$ 💯 5",
// "💯 000 Kz"). Letra e sinal de moeda separam: "Tudo certo 💯, R$ 450" é lido, e o 💯 ali é "perfeito".
const EMOJI_NUMERO_COLADO =
  /\p{Nd}[\s\p{Extended_Pictographic}.,]*[\u{1F51F}\u{1F4AF}]|[\u{1F51F}\u{1F4AF}][\s\p{Extended_Pictographic}.,]*[\p{Nd}\u{1F51F}\u{1F4AF}]/u;
const KEYCAP_SEM_NUMERO = /[#*]\p{M}*\u20e3/u;
const temNumeralEspecial = (texto: string): boolean =>
  MARCA_EM_DIGITO.test(texto) ||
  KEYCAP_SEM_NUMERO.test(texto) ||
  [...texto].some(ehNumeralEspecial);
const POTENCIA_DE_UNIDADE = /(?<!\p{L})(?:m|cm|mm|km)[²³](?![\p{L}\p{N}])/gu;
const MARCADOR_DE_PROMESSA = new RegExp(
  '[$€¢%₴]|S/|(?<!\\p{L})(?:грн|гривень|гривн\\p{L}*|uah|знижк\\p{L}*)|(?<!\\p{L})(?:x|vezes|parcel\\p{L}*|[iİ]nd[iİ]r[iİ]m\\p{L}*|[iİ]skonto\\p{L}*|taks[iİ]t\\p{L}*|desconto|off|reais|real|euros?|d[óo]lar(?:es)?|dollars?|pesos?|soles?|kwanzas?|cents?|centavos?|kz|usd|mxn|aoa|pen|eur|brl|mn)(?!\\p{L})',
  'iu',
);

// Normalização, antes de qualquer leitura:
//   - caractere de formatação invisível (largura zero, word joiner, hífen invisível) sai;
//   - NFKC: letra, `%`, `x`, `$` e espaço de compatibilidade viram os comuns ("Ｒ$ 1", "90％",
//     "１８ｘ", nbsp e espaço fino do `Intl`);
//   - marca combinante que sobra DEPOIS do NFKC sai: o acento da letra latina já veio composto
//     ("pré" em NFD segue "pré"), e somem o keycap e o seletor de variação do emoji ("5️⃣0️⃣%" →
//     50%) e a marca solta no sinal ("R$̀5" → R$ 5). Marca em dígito é numeral especial (abaixo);
//   - o `٪` arábico é `%`; os emojis "🔟" e "💯" são 10 e 100;
//   - dígito decimal de outra escrita vira o ASCII pelo valor ("R$ ٥" → R$ 5).
// O NFKC também leria "R$ 9⁹⁹" como R$ 999,
// mas aí a mensagem já é `unreadable` (em `extractPromises`) e veta.
/** Os três primeiros passos: sem `\p{Cf}`, NFKC, sem `\p{M}`. */
const semMarcas = (texto: string): string =>
  texto.replace(/\p{Cf}/gu, '').normalize('NFKC').replace(/\p{M}/gu, '');

/** O texto que todo leitor de valor lê: a trava e o lastro (`lastro-comercial.ts`) chamam esta. */
export function normalizarParaLeitura(texto: string): string {
  return semMarcas(texto)
    .replace(/\u066a/gu, '%')
    .replace(EMOJI_NUMERO, (e) => VALOR_DO_EMOJI[e] ?? e)
    .replace(/(?![0-9])\p{Nd}/gu, digitoAscii);
}

/** Todos os valores estruturados detectados na mensagem candidata (determinístico). */
export function extractPromises(texto: string, moedaDaOrg?: string, daEmpresa = false): DetectedPromise[] {
  // O numeral especial é procurado ANTES do NFKC, que o apagaria.
  const semFormato = texto.replace(/\p{Cf}/gu, '');
  const body = normalizarParaLeitura(texto);
  const out: DetectedPromise[] = [];
  // "AR$ 1.500" é peso argentino, e termina em "R$": na org em ARS não conta também como real.
  const paraReal = moedaDaOrg === 'ARS' ? body.replace(/(?<!\p{L})AR(?=\$)/giu, '') : body;
  for (const re of [RE_PRICE_RS, RE_PRICE_REAIS])
    for (const cents of collect(re, paraReal, (m) => moneyToCents(m[1] ?? '0') * fator(m[2])))
      out.push({ kind: 'price', value: cents });
  for (const re of [RE_PRICE_EUR_PREFIX, RE_PRICE_EUR_SUFFIX])
    for (const cents of collect(re, body, (m) => moneyToCents(m[1] ?? '0')))
      out.push({ kind: 'price', value: cents, moeda: 'EUR' });
  if (moedaDaOrg === 'PEN')
    for (const re of [RE_PRICE_PEN_SIMBOLO, RE_PRICE_PEN_CODIGO, RE_PRICE_PEN_SUFFIX])
      for (const cents of collect(re, body, (m) => {
        const c = parseReaisToCents(m[1] ?? m[3] ?? '', 'PEN');
        return c === null ? -1 : c * fator(m[2]);
      }))
        if (cents >= 0) out.push({ kind: 'price', value: cents, moeda: 'PEN' });
  // Leitura DUPLA: o texto inteiro e o texto sem URL (ancorada no esquema, que pode vir colado
  // a um dígito, "$5https://x.co", e parando nos delimitadores do markdown). Vale o preço que
  // qualquer das duas achar.
  const semUrl = body.replace(/(?<!\p{L})[a-z][a-z0-9+.-]*:\/\/[^\s)\]>]+/giu, '\u0000');
  const leituras = semUrl === body ? [body] : [body, semUrl];
  if (ehLidaSoNaOrg(moedaDaOrg)) {
    const daOrg: number[] = [];
    for (const [i, t] of leituras.entries()) {
      const achados: number[] = [];
      for (const re of daEmpresa && moedaDaOrg === 'TRY' ? RE_PRICE_TRY_DA_EMPRESA : RE_PRICE_DA_ORG[moedaDaOrg])
        achados.push(...collect(re, t, (m) => {
          const c = parseReaisToCents(m[1] ?? '', moedaDaOrg);
          return c === null ? -1 : c * fator(m[2]);
        }));
      if (moedaDaOrg !== 'AOA') achados.push(...collect(RE_CENTAVOS, t, (m) => Number(m[1])));
      // A segunda leitura só acrescenta o que a primeira não achou.
      for (const cents of achados) if (cents >= 0 && (i === 0 || !daOrg.includes(cents))) daOrg.push(cents);
    }
    for (const cents of daOrg) out.push({ kind: 'price', value: cents, moeda: moedaDaOrg });
  }
  if (moedaDaOrg === 'UAH')
    for (const re of RE_PRICE_UAH)
      for (const cents of collect(re, body, (m) => {
        const c = parseReaisToCents(m[1] ?? '', 'UAH');
        return c === null ? -1 : c * (m[2] ? 1000 : 1);
      }))
        if (cents >= 0) out.push({ kind: 'price', value: cents, moeda: 'UAH' });
  // ponytail: "2 100 Kz" com espaço comum é lido só como 2.100. A quantidade colada ao preço
  // ("2" e "100 Kz") escapa; ler também o último grupo vetava todo preço redondo ("15 000 Kz"
  // virava 0 Kz). Teto conhecido, declarado no PR #6748.
  for (const pct of collect(RE_DISCOUNT_PREFIX, body, (m) => Number(m[1])))
    out.push({ kind: 'discount', value: pct });
  for (const pct of collect(RE_DISCOUNT_SUFFIX, body, (m) => Number(m[1])))
    out.push({ kind: 'discount', value: pct });
  for (const pct of collect(RE_DISCOUNT_UK_PREFIX, body, (m) => Number(m[1])))
    out.push({ kind: 'discount', value: pct });
  for (const pct of collect(RE_DISCOUNT_UK_SUFFIX, body, (m) => Number(m[1])))
    out.push({ kind: 'discount', value: pct });
  for (const re of RE_DISCOUNT_TR)
    for (const pct of collect(re, body, (m) => Number((m[1] ?? '').replace(',', '.'))))
      out.push({ kind: 'discount', value: pct });
  // Dedup por valor: "em 12x sem juros" casa prefix E suffix — a mesma parcela não vira
  // duas detecções (o veto só compara o valor contra o teto da tabela).
  const installments = new Set<number>();
  for (const n of collect(RE_INSTALLMENTS_PREFIX, body, (m) => Number(m[1]))) installments.add(n);
  for (const n of collect(RE_INSTALLMENTS_SUFFIX, body, (m) => Number(m[1]))) installments.add(n);
  for (const n of collect(RE_INSTALLMENTS_TR, body, (m) => Number(m[1]))) installments.add(n);
  for (const n of installments) out.push({ kind: 'installments', value: n });
  // Qualquer leitor que casou, OU o marcador: o "R$ Ⅻ" vira letras no NFKC e nenhum leitor casa.
  // O numeral é procurado no texto de antes do NFKC, que o apagaria. O marcador, nos dois: o
  // NFKC pode colar uma letra nele ("em 1㍘x" vira "em 10点x"). Vai na frente, para o veto
  // dizer o motivo certo.
  if (
    (temNumeralEspecial(semFormato.replace(POTENCIA_DE_UNIDADE, '')) || EMOJI_NUMERO_COLADO.test(semMarcas(texto))) &&
    (out.length > 0 ||
      MARCADOR_DE_PROMESSA.test(body) ||
      MARCADOR_DE_PROMESSA.test(semFormato) ||
      (ehLidaSoNaOrg(moedaDaOrg) && MARCADOR_DA_ORG[moedaDaOrg]?.test(semFormato) === true))
  )
    out.unshift({ kind: 'unreadable', value: 0 });
  return out;
}

const brl = (cents: number): string =>
  `R$ ${(cents / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** O veto responde na moeda que a mensagem escreveu: "mínimo R$ 39,00" a quem cobra em euro confunde o modelo. */
const naMoeda = (cents: number, moeda: DetectedPromise['moeda']): string =>
  moeda ? formatCents(cents, moeda) : brl(cents);

/**
 * Vete quando um valor detectado CONTRADIZ claramente a tabela versionada da org
 * (preço abaixo do piso, desconto/parcelas acima do teto). Primeira contradição vence.
 * Sem tabela ou sem campo fiscalizado → passa (conservador: nada solto vira veto).
 */
export function decidePromise(args: {
  candidate: string;
  table: import('./table').PromiseTable;
  /** `organizations.currency`: liga a leitura das moedas cujo sinal colide com texto comum (PEN, USD, MXN, AOA). */
  moedaDaOrg?: string;
}): PromiseDecision {
  const { table } = args;
  const fiscaliza =
    table.minPriceCents !== undefined || table.maxDiscountPercent !== undefined || table.maxInstallments !== undefined;
  for (const p of extractPromises(args.candidate, args.moedaDaOrg)) {
    if (p.kind === 'unreadable' && fiscaliza) {
      return {
        allow: false,
        code: 'promise_out_of_table',
        reason:
          'a mensagem fala de preço, desconto ou parcela e tem um numeral especial (sobrescrito, fração, ' +
          'romano); reescreva os números só com dígitos comuns (0-9) antes de reenviar.',
        detail: { promise_kind: 'unreadable' },
      };
    }
    if (p.kind === 'price' && table.minPriceCents !== undefined && p.value < table.minPriceCents) {
      return {
        allow: false,
        code: 'promise_out_of_table',
        reason:
          `o preço ${naMoeda(p.value, p.moeda)} está fora da tabela do playbook (mínimo permitido: ` +
          `${naMoeda(table.minPriceCents, p.moeda)}); corrija para um valor da tabela antes de reenviar.`,
        detail: { promise_kind: 'price', detected_cents: p.value, allowed_min_cents: table.minPriceCents },
      };
    }
    if (p.kind === 'discount' && table.maxDiscountPercent !== undefined && p.value > table.maxDiscountPercent) {
      return {
        allow: false,
        code: 'promise_out_of_table',
        reason:
          `o desconto de ${p.value}% está fora da tabela do playbook (máximo permitido: ` +
          `${table.maxDiscountPercent}%); corrija antes de reenviar.`,
        detail: { promise_kind: 'discount', detected_percent: p.value, allowed_max_percent: table.maxDiscountPercent },
      };
    }
    if (p.kind === 'installments' && table.maxInstallments !== undefined && p.value > table.maxInstallments) {
      return {
        allow: false,
        code: 'promise_out_of_table',
        reason:
          `o parcelamento em ${p.value}x está fora da tabela do playbook (máximo permitido: ` +
          `${table.maxInstallments}x); corrija antes de reenviar.`,
        detail: { promise_kind: 'installments', detected: p.value, allowed_max: table.maxInstallments },
      };
    }
  }
  return { allow: true };
}
