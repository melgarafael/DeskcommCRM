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
 * Na org em USD: `$`, `US$`, `USD` e "dólares". Na org em MXN: `$`, `MX$` e `MXN`
 * ("pesos" por extenso fica de fora: é também peso de academia). Na org em AOA: `Kz`, `AOA` e "kwanzas", com o milhar por espaço
 * (`1 234,50 Kz`, como o `Intl` de pt-AO escreve).
 *
 * `k`, `mil` e milhão multiplicam em toda moeda, o `R$` incluído: "R$ 2k" é
 * R$ 2.000, não R$ 2 — lido mil vezes menor, o preço legítimo virava veto.
 */

import { formatCents, parseReaisToCents } from '@/lib/money';

export type PromiseKind = 'price' | 'discount' | 'installments';

export interface DetectedPromise {
  kind: PromiseKind;
  /** preço em centavos; desconto em %; parcelamento em nº de parcelas. */
  value: number;
  /** Moeda que o PRÓPRIO texto escreveu, para o veto responder nela. Ausente = real. */
  moeda?: 'EUR' | 'PEN' | 'USD' | 'MXN' | 'AOA';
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
// "2 millones". Seguido de letra não é multiplicador ("R$ 2 kits", "5 milímetros"). Quebra de
// linha não junta: em "R$ 1\nmil clientes" o "mil" é de outra frase, e multiplicá-lo tirava
// do veto um preço de R$ 1. Os três espaços são os que o `Intl` escreve (comum, nbsp, fino).
const MULT = '([\\u0020\\u00a0\\u202f]?(?:[Mm]ilh(?:ões|oes|ão|ao)|[Mm]ill(?:ones|ón|on)|[Mm]il|[Kk])(?![\\p{L}\\p{N}]))?';
const fator = (mult: string | undefined): number => (!mult ? 1 : /mil[hl]/i.test(mult) ? 1_000_000 : 1000);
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
const RE_PRICE_PEN_SIMBOLO = /(?<![\p{L}\p{N}/])[Ss]\s?\/\.?\s*(\d[\d.,]*\d|\d)([\u0020\u00a0\u202f]?(?:mil|k)(?![\p{L}\p{N}]))?/gu;
const RE_PRICE_PEN_CODIGO =
  /(?<![\p{L}\p{N}/])PEN\s*(\d[\d.,]*\d|\d)(?:([\u0020\u00a0\u202f]?(?:mil|k))(?![\p{L}\p{N}])|(?![\d.,]*\p{L}))/gu;
const RE_PRICE_PEN_SUFFIX =
  /(?<![\p{L}\p{N}.,])(\d[\d.,]*\d|\d)([\u0020\u00a0\u202f]?(?:mil|k))?\s*(?:(?:(?:[Nn]uevos|NUEVOS)\s+)?(?:[Ss]ol(?:es)?|SOL(?:ES)?)|PEN)(?![\p{L}\p{N}])|(?<![\p{L}\p{N}.,])(\d[\d.,]*\d|\d)\s*[Ss]\s?\/\.?/gu;
// Dólar, peso mexicano e kwanza: só na org daquela moeda (ver o cabeçalho). Bordas:
//   - Antes do sinal: nem letra, nem dígito, nem `/`, `=`, `?`, `&` ou outro `$`. O `R$` e o
//     `US$` não viram `$` noutra org; URL (`loja.com/$5`, `?p=$5`) e senha (`Abc$1`,
//     `Pa$$123`) não viram preço.
//   - O `$` sozinho não é lido logo depois do código da OUTRA moeda: "US $5" não é peso, e
//     "MX $5" não é dólar.
//   - Entre o sinal e o número, espaço ou emoji ("$ 💵 1.50"); o decimal sem zero à
//     esquerda ("$.50") também é número.
//   - Depois do número, letra colada barra ("$123abc" é senha), exceto o multiplicador. O
//     código ISO colado ("$1.00USD") é lido pela regex do sufixo.
//   - Código ISO e `Kz` em maiúscula ou minúscula ("usd 1.50", "1,50 kz"): ao lado de um
//     número, na org daquela moeda, não há outra leitura.
//   - "pesos" por extenso NÃO é lido: em espanhol é também a palavra de peso ("Levanta 5 pesos
//     de 2 kg"). "Dólares"/"dollars" não têm outra leitura e seguem lidos.
//   - O `$` sozinho depois de "use"/"usa"/"usar" não é preço: "Use $1 na substituição" é a
//     referência de grupo da regex, não um valor.
const SEP = '(?:\\s|\\p{Extended_Pictographic}|\\uFE0F|\\u200D)*';
const NUMERO = '\\d[\\d.,]*\\d|\\d';
const NUMERO_OU_FRACAO = `${NUMERO}|\\.\\d{1,2}(?!\\d)`;
/** "usd" → "[Uu][Ss][Dd]": caixa livre só no trecho de letras, nunca dentro de um escape. */
const caixaLivre = (codigos: string): string =>
  codigos.replace(/\p{L}/gu, (c) => `[${c.toUpperCase()}${c.toLowerCase()}]`);
/** O `$` sozinho, desde que não venha logo depois do código de outra moeda nem de "use". */
const cifraSemCodigo = (outros: string): string =>
  `(?<!(?<![\\p{L}\\p{N}])(?:${caixaLivre(outros)})\\s?|(?<![\\p{L}\\p{N}])[Uu]s(?:e|a|ar)\\s+)\\$`;
const precosDaOrg = (antes: string, depois: string, numero: string): RegExp[] => [
  new RegExp(
    `(?<![\\p{L}\\p{N}/=?&$])(?:${antes})${SEP}(${numero})(?:${MULT.slice(0, -1)}|(?![.,]?\\p{N}|\\p{L}))`,
    'gu',
  ),
  new RegExp(
    `(?<![\\p{L}\\p{N}.,]|\\p{N}[\\u0020\\u00a0\\u202f])(${numero})${MULT}\\s*(?:${depois})(?![\\p{L}\\p{N}])`,
    'gu',
  ),
];
const RE_PRICE_DA_ORG = {
  USD: precosDaOrg(
    `${caixaLivre('USD')}\\s?\\$|${caixaLivre('US')}\\$|${caixaLivre('U')}\\$|${cifraSemCodigo('MXN|MX|MN')}|${caixaLivre('USD')}`,
    `${caixaLivre('USD')}|[Dd][óo]lar(?:es)?|[Dd]ollars?`,
    NUMERO_OU_FRACAO,
  ),
  MXN: precosDaOrg(
    `${caixaLivre('MXN')}\\s?\\$|${caixaLivre('MX')}\\$|${caixaLivre('MN')}\\$|${cifraSemCodigo('USD|US|U')}|${caixaLivre('MXN')}`,
    caixaLivre('MXN'),
    NUMERO_OU_FRACAO,
  ),
  // O milhar do kwanza é ESPAÇO ("1 234,50 Kz"): sem ele, lia-se 234,50.
  AOA: precosDaOrg(
    `${caixaLivre('Kz')}|${caixaLivre('AOA')}`,
    `${caixaLivre('Kz')}|${caixaLivre('AOA')}|[Kk]wanzas?`,
    `\\d{1,3}(?:[\\u0020\\u00a0\\u202f]\\d{3})+(?:,\\d+)?|${NUMERO}`,
  ),
};
// Centavos de dólar e de peso por extenso ou `¢` ("99¢", "99 cents", "50 centavos"): o
// número já é o valor em centavos.
const RE_CENTAVOS = /(?<![\p{L}\p{N}.,])(\d+)[   ]?(?:¢|[Cc]ents?|[Cc]entavos?)(?![\p{L}\p{N}])/gu;
// Desconto: exige a palavra "desconto"/"off" adjacente ao percentual (conservador —
// "100% satisfação" não é desconto).
const RE_DISCOUNT_PREFIX = /desconto\s+(?:de\s+)?(\d{1,3})\s*(?:%|por\s*cento)/gi;
const RE_DISCOUNT_SUFFIX = /(\d{1,3})\s*(?:%|por\s*cento)\s*(?:de\s+)?(?:desconto|off)/gi;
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

/** Todos os valores estruturados detectados na mensagem candidata (determinístico). */
export function extractPromises(body: string, moedaDaOrg?: string): DetectedPromise[] {
  const out: DetectedPromise[] = [];
  for (const re of [RE_PRICE_RS, RE_PRICE_REAIS])
    for (const cents of collect(re, body, (m) => moneyToCents(m[1] ?? '0') * fator(m[2])))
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
  if (moedaDaOrg === 'USD' || moedaDaOrg === 'MXN' || moedaDaOrg === 'AOA')
    for (const re of RE_PRICE_DA_ORG[moedaDaOrg])
      for (const cents of collect(re, body, (m) => {
        const c = parseReaisToCents(m[1] ?? '', moedaDaOrg);
        return c === null ? -1 : c * fator(m[2]);
      }))
        if (cents >= 0) out.push({ kind: 'price', value: cents, moeda: moedaDaOrg });
  // "2 100 Kz" com espaço COMUM é ambíguo: milhar (2.100) ou quantidade e preço ("2", "100 Kz").
  // A trava registra as duas leituras e veta se qualquer uma ficar abaixo do piso. O espaço
  // que o `Intl` escreve (nbsp, fino) não é ambíguo: ninguém digita um para separar palavras.
  if (moedaDaOrg === 'AOA')
    for (const re of RE_PRICE_DA_ORG.AOA)
      for (const cents of collect(re, body, (m) => {
        const ultimo = /^\d{1,3}(?:[\u0020\u00a0\u202f]\d{3})*\u0020(\d{3}(?:,\d+)?)$/u.exec(m[1] ?? '')?.[1];
        const c = ultimo === undefined ? null : parseReaisToCents(ultimo, 'AOA');
        return c === null ? -1 : c * fator(m[2]);
      }))
        if (cents >= 0) out.push({ kind: 'price', value: cents, moeda: 'AOA' });
  if (moedaDaOrg === 'USD' || moedaDaOrg === 'MXN')
    for (const cents of collect(RE_CENTAVOS, body, (m) => Number(m[1])))
      out.push({ kind: 'price', value: cents, moeda: moedaDaOrg });
  for (const pct of collect(RE_DISCOUNT_PREFIX, body, (m) => Number(m[1])))
    out.push({ kind: 'discount', value: pct });
  for (const pct of collect(RE_DISCOUNT_SUFFIX, body, (m) => Number(m[1])))
    out.push({ kind: 'discount', value: pct });
  // Dedup por valor: "em 12x sem juros" casa prefix E suffix — a mesma parcela não vira
  // duas detecções (o veto só compara o valor contra o teto da tabela).
  const installments = new Set<number>();
  for (const n of collect(RE_INSTALLMENTS_PREFIX, body, (m) => Number(m[1]))) installments.add(n);
  for (const n of collect(RE_INSTALLMENTS_SUFFIX, body, (m) => Number(m[1]))) installments.add(n);
  for (const n of installments) out.push({ kind: 'installments', value: n });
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
  for (const p of extractPromises(args.candidate, args.moedaDaOrg)) {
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
