import { BANDAS_DA_NOTA, type FaixaDaNota } from "@/lib/leads/score-writer";

/**
 * CONDIÇÃO PELA NOTA DE CHANCE DE COMPRA — "só se a nota for 60 ou mais".
 *
 * ─── O que faltava ────────────────────────────────────────────────────────
 *
 * A nota (`crm_lead_scores.ai_probability`, 0 a 100) e a faixa (`frio`,
 * `morno`, `quente`) eram calculadas, apareciam no resumo do evento e não
 * podiam ser CONDICIONADAS nas regras do operador. Uma regra de retomada
 * "para quem está morno ou quente" disparava igual para o lead frio — punha
 * o mesmo esforço em quem nunca demonstrou interesse.
 *
 * ─── A régua ──────────────────────────────────────────────────────────────
 *
 *  - `ai_probability`: número de 0 a 100, com os operadores numéricos que já
 *    existem (`eq`, `neq`, `gte`, `lte`). `gte 60` é o caso da issue.
 *  - `ai_probability_band`: igualdade e diferença contra uma das três faixas.
 *    Comparar faixa com "contém" ou "maior que" não quer dizer nada, então o
 *    par nem é oferecido (ver `vocabulario.ts`).
 *
 * ─── Ausência e lixo NÃO autorizam nada ───────────────────────────────────
 *
 * Lead sem linha em `crm_lead_scores`, nota nula, faixa nula, texto no lugar
 * do número, número fora de 0..100: tudo responde `false` para TODO operador
 * — inclusive `neq`. É a mesma doutrina de `condicao-por-data.ts` e de
 * `evaluateCheck` para `last_outcome` nulo: ausência não prova a negativa.
 * Sem isso, "não é quente" mandaria o lead nunca pontuado pelo ramo do morno,
 * que é o defeito que esta condição existe para fechar.
 */

/** Os dois campos que a nota expõe ao catálogo de condições. */
export const CAMPOS_DA_NOTA = ["ai_probability", "ai_probability_band"] as const;
export type CampoDaNota = (typeof CAMPOS_DA_NOTA)[number];

export function ehCampoDeNota(campo: string): campo is CampoDaNota {
  return (CAMPOS_DA_NOTA as readonly string[]).includes(campo);
}

/** Operadores que a nota NUMÉRICA entende — os mesmos que `steps_taken` usa. */
export const OPS_DA_NOTA_NUMERICA = ["eq", "neq", "gte", "lte"] as const;
/** Operadores que a FAIXA entende — comparar faixa só faz sentido por igualdade. */
export const OPS_DA_FAIXA = ["eq", "neq"] as const;

export function opsDoCampoDeNota(campo: CampoDaNota): readonly string[] {
  return campo === "ai_probability" ? OPS_DA_NOTA_NUMERICA : OPS_DA_FAIXA;
}

export function ehOpDoCampoDeNota(campo: CampoDaNota, op: string): boolean {
  return opsDoCampoDeNota(campo).includes(op);
}

/** A faixa de um valor guardado, ou `null` quando não é uma das três. */
export function faixaDoValor(valor: unknown): FaixaDaNota | null {
  if (typeof valor !== "string") return null;
  const limpo = valor.trim().toLowerCase();
  return (BANDAS_DA_NOTA as readonly string[]).includes(limpo) ? (limpo as FaixaDaNota) : null;
}

/** A nota de um valor guardado, ou `null` quando não é número de 0 a 100. */
export function numeroDoValor(valor: unknown): number | null {
  if (typeof valor !== "number" || !Number.isFinite(valor)) return null;
  if (valor < 0 || valor > 100) return null;
  return valor;
}

/** O valor esperado da regra como número — `null` quando o que foi gravado não é nota. */
function notaEsperada(esperado: string | number): number | null {
  const texto = String(esperado).trim();
  if (texto === "") return null;
  const n = Number(texto);
  return numeroDoValor(n);
}

/**
 * A condição pela nota, avaliada. **Nunca devolve `true` sem nota legível** —
 * ver a seção de ausência no cabeçalho.
 */
export function avaliarNota(entrada: {
  campo: CampoDaNota;
  /** O que está gravado: `ai_probability` (número) ou `ai_probability_band` (texto). */
  valorAtual: unknown;
  op: string;
  /** O que a regra pede — pode chegar como texto do formulário. */
  esperado: string | number;
}): boolean {
  if (!ehOpDoCampoDeNota(entrada.campo, entrada.op)) return false;

  if (entrada.campo === "ai_probability") {
    const atual = numeroDoValor(entrada.valorAtual);
    const alvo = notaEsperada(entrada.esperado);
    // Ausência de nota não vira 0 e não satisfaz negação nenhuma.
    if (atual === null || alvo === null) return false;
    if (entrada.op === "eq") return atual === alvo;
    if (entrada.op === "neq") return atual !== alvo;
    if (entrada.op === "gte") return atual >= alvo;
    if (entrada.op === "lte") return atual <= alvo;
    return false;
  }

  const atual = faixaDoValor(entrada.valorAtual);
  const alvo = faixaDoValor(entrada.esperado);
  if (atual === null || alvo === null) return false;
  if (entrada.op === "eq") return atual === alvo;
  if (entrada.op === "neq") return atual !== alvo;
  return false;
}
