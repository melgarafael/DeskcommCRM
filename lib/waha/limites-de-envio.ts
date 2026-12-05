/**
 * O teto do CANAL, que é menor que o do CRM — e por isso mora em módulo próprio.
 *
 * O CRM aceita 100 MB por arquivo (`MAX_MEDIA_BYTES`) porque é o que o Storage
 * self-hosted guarda sem drama. O WhatsApp NÃO aceita isso por tipo: pelo
 * aplicativo (o que o WAHA NOWEB espelha), imagem, vídeo e áudio vão até 16 MB;
 * só documento chega a 100 MB.
 *
 * Sem esta régua o defeito é caro e silencioso: o operador sobe um vídeo de
 * 40 MB, o upload conclui, a bolha mostra ✓ e o WAHA recusa no `sendVideo`
 * depois de baixar o arquivo inteiro. A mensagem "não saiu" chega DEPOIS de o
 * usuário acreditar que saiu — exatamente o que a #5305 pede para separar.
 *
 * Áudio entra na mesma lista porque `sendVoice` também é mídia de 16 MB; uma
 * nota de voz maior que isso não é gravação de navegador, é arquivo colado.
 */
import { MAX_MEDIA_BYTES } from "@/lib/messaging/media/types";

/** O teto por tipo, em bytes. `document` é o único que chega ao teto do CRM. */
export const TETO_DO_WHATSAPP_POR_TIPO: Record<string, number> = {
  image: 16 * 1024 * 1024,
  video: 16 * 1024 * 1024,
  audio: 16 * 1024 * 1024,
  document: MAX_MEDIA_BYTES,
};

/**
 * A frase da recusa do canal. Chave do dicionário — é esta string literal que
 * `traduzir` procura, e ela é deliberadamente diferente da frase do teto do CRM
 * para o operador saber QUAL limite bateu.
 */
export const MENSAGEM_DE_LIMITE_DO_CANAL =
  "O WhatsApp não envia vídeo, imagem ou áudio acima de 16 MB. O arquivo continua salvo no CRM — para o cliente, compartilhe por link.";

/**
 * `null` = o canal aceita; string = motivo claro da recusa, para a rota devolver
 * antes de gastar upload. Tipo desconhecido não é recusado aqui: quem barra tipo
 * é a allowlist do upload, e duas cercas para o mesmo defeito se contradizem.
 *
 * `document` hoje nunca recusa: o teto do WhatsApp para documento (100 MB) é o
 * mesmo do CRM (`MAX_MEDIA_BYTES`). Fica na tabela porque é ele que documenta
 * por que o documento pode ir a 100 MB e o vídeo não.
 */
export function recusaDoEnvioPeloWhatsApp(kind: string, sizeBytes: number): string | null {
  const teto = TETO_DO_WHATSAPP_POR_TIPO[kind];
  if (teto === undefined || sizeBytes <= teto) return null;
  return MENSAGEM_DE_LIMITE_DO_CANAL;
}
