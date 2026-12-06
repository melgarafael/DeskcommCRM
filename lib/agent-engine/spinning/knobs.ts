/**
 * Merge do jsonb `channel_knobs.spinning_knobs` sobre os defaults conservadores.
 *
 * Vive fora de `store.ts` — que faz I/O — porque a TELA lê o MESMO objeto: o
 * painel "Proteção de envio" mostra os limites que o gate aplica, e uma segunda
 * cópia da regra ("campo ausente = default") faria a ficha anunciar um número
 * que o motor não usa. Módulo puro, sem `node:crypto` (é alcançável pelo bundle
 * de cliente via `lib/ai/pacing-knobs.ts`).
 */
import { SPINNING_DEFAULTS, type SpinningKnobs } from './defaults';

/**
 * Valida o shape do jsonb de knobs (defesa em profundidade com o CHECK da 0011:
 * cobre linha legada / escritor externo). Não-objeto → null (o load usa defaults +
 * warn). Objeto → merge por campo sobre os defaults: campo ausente/errado usa o
 * default conservador silenciosamente (o CHECK só garante "é objeto"; campo a
 * campo é aqui). Regex inválido em allowlistPatterns é tratado no engine (não isenta).
 */
export function parseSpinningKnobs(value: unknown): SpinningKnobs | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const o = value as Record<string, unknown>;
  const num = (v: unknown, fallback: number): number =>
    typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  const patterns =
    Array.isArray(o.allowlistPatterns) && o.allowlistPatterns.every((p) => typeof p === 'string')
      ? (o.allowlistPatterns as string[])
      : SPINNING_DEFAULTS.allowlistPatterns;
  return {
    windowSize: num(o.windowSize, SPINNING_DEFAULTS.windowSize),
    similarityThreshold: num(o.similarityThreshold, SPINNING_DEFAULTS.similarityThreshold),
    repetitionThreshold: num(o.repetitionThreshold, SPINNING_DEFAULTS.repetitionThreshold),
    allowlistMaxLength: num(o.allowlistMaxLength, SPINNING_DEFAULTS.allowlistMaxLength),
    allowlistPatterns: patterns,
  };
}
