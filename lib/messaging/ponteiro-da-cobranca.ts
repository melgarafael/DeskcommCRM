/**
 * O PONTEIRO DA COBRANÇA numa mensagem (ADR-0009): `messages.metadata` guarda só
 * o id, posto pelo servidor e retirado do que o cliente da API manda. O cartão lê
 * a situação da tabela, nunca de um retrato aqui.
 */
export const CHAVE_DA_COBRANCA = "pagamento_recebimento_id";

export function cobrancaDaMensagem(metadata: unknown): string | null {
  const id = metadata && typeof metadata === "object" ? (metadata as Record<string, unknown>)[CHAVE_DA_COBRANCA] : null;
  return typeof id === "string" && id !== "" ? id : null;
}
