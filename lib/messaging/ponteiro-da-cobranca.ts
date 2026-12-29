import { ehCodigoPix } from "./codigo-pix";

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

/**
 * O texto como o MODELO o lê: sem o link e sem o código. Lidos, ele os copiaria
 * numa resposta sua, trocando um caractere ou mandando uma cobrança já encerrada.
 */
export function semLinkNemCodigo(body: string, metadata: unknown): string {
  if (ehCodigoPix(body)) return "[código Pix, enviado pelo sistema]";
  return cobrancaDaMensagem(metadata) ? body.replace(/https?:\/\/\S+/g, "[link de pagamento, enviado pelo sistema]") : body;
}
