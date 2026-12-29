/**
 * Títulos dos avisos de urgência retida pelo teto de envio. Saem com `kind='handoff'`
 * sem haver passagem para pessoa, e `fn_passagens_registro_desde` (migration 9799) os
 * reconhece pelo texto: mudou aqui, mude o `not like` de lá.
 * Gate: `tests/invariants/passagens-conta-unica.test.ts`.
 */
export const TITULO_URGENCIA_NO_TETO = 'Lead com sinal de urgência represado pelo cap de envio do número';
export const TITULO_RISCO_NO_TETO =
  'Lead com risco percebido pelo modelo de decisão represado pelo cap de envio';
