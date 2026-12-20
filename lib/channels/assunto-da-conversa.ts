/**
 * O ASSUNTO do fio, quando a conversa o guarda (canal `email`, issue #1121).
 *
 * `conversations` não tem coluna de título/assunto: o que a ingestão de e-mail
 * (fatia seguinte) guardar do cabeçalho mora em `conversations.metadata`. Este
 * helper lê de lá sem confundir ausência com erro — devolve `null` quando não
 * há assunto, e o adapter usa `(sem assunto)`.
 *
 * Fica fora do adapter porque quem MONTA o envelope é o handler, e a leitura do
 * metadado da conversa é decisão de quem já tem a linha em mãos.
 */
export function assuntoDaConversa(metadata: unknown): string | null {
  if (typeof metadata !== "object" || metadata === null) return null;
  const m = metadata as Record<string, unknown>;
  for (const chave of ["email_subject", "assunto", "subject"]) {
    const valor = m[chave];
    if (typeof valor === "string" && valor.trim().length > 0) return valor.trim();
  }
  return null;
}
