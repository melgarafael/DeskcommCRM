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
 */

import { formatCents, parseReaisToCents } from '@/lib/money';

export type PromiseKind = 'price' | 'discount' | 'installments';

export interface DetectedPromise {
  kind: PromiseKind;
  /** preço em centavos; desconto em %; parcelamento em nº de parcelas. */
  value: number;
  /** Moeda que o PRÓPRIO texto escreveu, para o veto responder nela. Ausente = real. */
  moeda?: 'EUR' | 'PEN';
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
// grupo aceita com ou sem centavos e com ou sem separador de milhar.
const MONEY = '(\\d{1,3}(?:\\.\\d{3})+(?:,\\d{2})?|\\d+(?:,\\d{2})?)';
const RE_PRICE_RS = new RegExp(`R\\$\\s*${MONEY}`, 'gi');
const RE_PRICE_REAIS = new RegExp(`${MONEY}\\s*(?:reais|real)\\b`, 'gi');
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
const RE_PRICE_PEN_SIMBOLO = /(?<![\p{L}\p{N}/])[Ss]\s?\/\.?\s*(\d[\d.,]*\d|\d)(\s*(?:mil|k)(?![\p{L}\p{N}]))?/gu;
const RE_PRICE_PEN_CODIGO =
  /(?<![\p{L}\p{N}/])PEN\s*(\d[\d.,]*\d|\d)(?:(\s*(?:mil|k))(?![\p{L}\p{N}])|(?![\d.,]*\p{L}))/gu;
const RE_PRICE_PEN_SUFFIX =
  /(?<![\p{L}\p{N}.,])(\d[\d.,]*\d|\d)(\s*(?:mil|k))?\s*(?:(?:(?:[Nn]uevos|NUEVOS)\s+)?(?:[Ss]ol(?:es)?|SOL(?:ES)?)|PEN)(?![\p{L}\p{N}])|(?<![\p{L}\p{N}.,])(\d[\d.,]*\d|\d)\s*[Ss]\s?\/\.?/gu;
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
  for (const cents of collect(RE_PRICE_RS, body, (m) => moneyToCents(m[1] ?? '0')))
    out.push({ kind: 'price', value: cents });
  for (const cents of collect(RE_PRICE_REAIS, body, (m) => moneyToCents(m[1] ?? '0')))
    out.push({ kind: 'price', value: cents });
  for (const re of [RE_PRICE_EUR_PREFIX, RE_PRICE_EUR_SUFFIX])
    for (const cents of collect(re, body, (m) => moneyToCents(m[1] ?? '0')))
      out.push({ kind: 'price', value: cents, moeda: 'EUR' });
  if (moedaDaOrg === 'PEN')
    for (const re of [RE_PRICE_PEN_SIMBOLO, RE_PRICE_PEN_CODIGO, RE_PRICE_PEN_SUFFIX])
      for (const cents of collect(re, body, (m) => {
        const c = parseReaisToCents(m[1] ?? m[3] ?? '', 'PEN');
        return c === null ? -1 : m[2] ? c * 1000 : c;
      }))
        if (cents >= 0) out.push({ kind: 'price', value: cents, moeda: 'PEN' });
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
  /** `organizations.currency`: liga a leitura das moedas cujo sinal colide com texto comum (PEN). */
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
