/**
 * As frases que identificam CONTA SEM SALDO no texto do provedor.
 *
 * Ficam num módulo sem dependências porque três decisões puros leem a MESMA
 * lista — a fila (`espera-de-saldo.ts`), a reserva configurada
 * (`reserva-da-assinatura.ts`) e a faixa de saldo do app
 * (`saude-do-saldo.ts`). Extrair daqui permite testar a classificação pura na
 * suíte rápida de cercas (`vitest.cercas.ts`), sem puxar a fila inteira.
 */
export const FRASES_DE_SEM_SALDO: ReadonlyArray<{ padrao: RegExp; provedor: 'anthropic' | 'openai' }> = [
  { padrao: /credit balance is too low/i, provedor: 'anthropic' },
  // "You have no credits remaining. Add credits to continue using the API…" —
  // a frase que a OpenAI devolveu numa VPS em set/2026 (5–10/09 e 21/09). Sem
  // ela a espera não acontecia: ~102 mil chamadas recusadas e 17 mil `job_dead`.
  { padrao: /insufficient_quota|exceeded your current quota|no credits remaining/i, provedor: 'openai' },
];
