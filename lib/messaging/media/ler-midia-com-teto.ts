import { MAX_MEDIA_BYTES, MediaTooLargeError } from "@/lib/messaging/media/types";

/**
 * O corpo de um download de mídia, contado enquanto é lido: passou de
 * `MAX_MEDIA_BYTES`, a leitura para ali e a conexão é encerrada. O
 * `content-length` só antecipa a recusa, porque é opcional.
 */
export async function lerMidiaComTeto(resposta: Response): Promise<Buffer> {
  if (Number(resposta.headers.get("content-length") ?? 0) > MAX_MEDIA_BYTES) {
    await resposta.body?.cancel().catch(() => undefined);
    throw new MediaTooLargeError();
  }
  const leitor = resposta.body?.getReader();
  if (!leitor) throw new Error("A mídia retornou um corpo vazio.");
  const pedacos: Uint8Array[] = [];
  let recebido = 0;
  for (;;) {
    const { done, value } = await leitor.read();
    if (done) return Buffer.concat(pedacos);
    recebido += value.byteLength;
    if (recebido > MAX_MEDIA_BYTES) {
      await leitor.cancel().catch(() => undefined);
      throw new MediaTooLargeError();
    }
    pedacos.push(value);
  }
}
