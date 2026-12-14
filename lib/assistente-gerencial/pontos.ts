/** As três conversas usam o mesmo painel e o mesmo extrato de consumo. */
export const chamadasDoAssistente = {
  conversa: { purpose: "gerencial_chat" },
  followup: { purpose: "gerencial_followup" },
  automacao: { purpose: "gerencial_automacao" },
} as const;

export const pontosDoAssistente = Object.values(chamadasDoAssistente).map((ponto) => ponto.purpose);

export function ehPontoDoAssistente(id: string): boolean {
  return pontosDoAssistente.some((ponto) => ponto === id);
}
