/**
 * O número de destino de uma ligação de saída: só dígitos, com "+" opcional no
 * começo, de 8 a 15 dígitos — a mesma faixa do CHECK de `contacts.phone_number`
 * (E.164 vai até 15; 8 cobre fixo local). Vale no corpo do POST
 * (`lib/schemas/calls.ts`) e em `originateCall`, que é o ponto comum a todo
 * chamador.
 */
export const NUMERO_DE_DESTINO = /^\+?\d{8,15}$/;

/** Tira espaço, parêntese e hífen — o que a tela de discagem deixa digitar. */
export function normalizarNumeroDeDestino(bruto: string): string {
  return bruto.replace(/[\s()-]/g, "");
}
