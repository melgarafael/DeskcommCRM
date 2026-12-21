/**
 * O `AudioSocket()` do Asterisk desliga a chamada depois de 2 s sem áudio em
 * nenhum dos dois lados ("Reached timeout after 2000 ms of no activity").
 * Entre atender e a primeira fala da IA há leitura no banco, abertura do
 * WebSocket e geração do áudio: visto ao vivo em 21/12/2026, a soma passou dos
 * 2 s e a ligação caiu. Um quadro de silêncio a cada 20 ms segura a linha.
 */
import type { Socket } from "node:net";

/** 20 ms de PCM16 a 8 kHz. */
export const BYTES_DO_QUADRO = 320;
export const MS_DO_QUADRO = 20;

/** Cabeçalho (tipo 0x10 + tamanho) e 320 bytes zerados. */
export const QUADRO_DE_SILENCIO: Buffer = (() => {
  const quadro = Buffer.alloc(3 + BYTES_DO_QUADRO);
  quadro.writeUInt8(0x10, 0);
  quadro.writeUInt16BE(BYTES_DO_QUADRO, 1);
  return quadro;
})();

/** Manda silêncio até a função devolvida ser chamada. */
export function segurarLinha(socket: Pick<Socket, "write" | "destroyed" | "writableEnded">): () => void {
  const timer = setInterval(() => {
    if (socket.destroyed || socket.writableEnded) return;
    socket.write(QUADRO_DE_SILENCIO);
  }, MS_DO_QUADRO);
  return () => clearInterval(timer);
}
