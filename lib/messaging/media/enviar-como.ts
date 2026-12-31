/**
 * "ENVIAR COMO" — figurinha e nota de vídeo (o "vídeo bolinha").
 *
 * O arquivo é o mesmo de sempre (uma imagem, um vídeo); o que muda é COMO o
 * WhatsApp o mostra. Por isso não é um tipo novo de anexo, e sim uma escolha
 * sobre o anexo que o passo já tem:
 *
 *   - `figurinha`     — a imagem WEBP sai como `type = 'sticker'` (o tipo já
 *                       existe no `messages_type_check` e no `messageTypeSchema`:
 *                       é o que a ingestão grava quando o cliente MANDA uma).
 *                       Só WEBP: o envio de figurinha do transporte por QR não
 *                       converte (o pedido de figurinha não tem `convert`, ao
 *                       contrário do vídeo e da voz), e um PNG enviado como
 *                       figurinha chega quebrado. Outra imagem sai como imagem.
 *   - `nota_de_video` — o vídeo continua `type = 'video'` e ganha a marca
 *                       `como_nota_de_video`, que o adapter do canal traduz
 *                       (o plano de envio de mídia do transporte por QR).
 *
 * A escolha só vale para o tipo que ela descreve: figurinha num PDF ou nota de
 * vídeo numa imagem é ignorada, e o arquivo sai como sairia sem ela. Não é
 * recusa de propósito — o passo foi salvo com um anexo que chega, e trocar o
 * anexo depois não deve fazer o follow-up parar de enviar.
 *
 * O CANAL decide no fim (`tipoDoEnvioNoCanal`): quem não declara a capacidade
 * recebe imagem e vídeo comuns. A régua mora aqui, num lugar só, e quem envia
 * (o handler de mensagens) a aplica para todo caminho — passo de follow-up,
 * API e MCP.
 */
import type { ChannelCapabilities } from "@/lib/channels/types";
import type { TipoDeMidiaComLegenda } from "./midia-com-legenda";

/** Chave do `messages.metadata` que registra o vídeo enviado como nota de vídeo. */
export const CHAVE_DA_NOTA_DE_VIDEO = "nota_de_video";

export const MODOS_DE_ENVIAR_COMO = ["figurinha", "nota_de_video"] as const;
export type EnviarComo = (typeof MODOS_DE_ENVIAR_COMO)[number];

/** O tipo da mídia depois da escolha: a figurinha é o único tipo novo. */
export type TipoDaMidiaEnviada = TipoDeMidiaComLegenda | "sticker";

export type MidiaComEscolha = {
  type: TipoDaMidiaEnviada;
  /** Presente (e `true`) só no vídeo que vai como nota de vídeo. */
  comoNotaDeVideo?: true;
};

/** A figurinha do WhatsApp é WEBP; é o único formato que vira figurinha. */
export const MIME_DA_FIGURINHA = "image/webp";

/** O MIME (sem parâmetros, minúsculo) é o da figurinha? Ausente = não é. */
function ehMimeDaFigurinha(mime: string | null | undefined): boolean {
  return (mime ?? "").split(";")[0]!.trim().toLowerCase() === MIME_DA_FIGURINHA;
}

/** Aplica a escolha do passo ao tipo do arquivo. Sem escolha, nada muda. */
export function aplicarEnviarComo(
  type: TipoDaMidiaEnviada,
  mime: string,
  enviarComo: EnviarComo | null | undefined,
): MidiaComEscolha {
  if (enviarComo === "figurinha" && type === "image" && ehMimeDaFigurinha(mime)) return { type: "sticker" };
  if (enviarComo === "nota_de_video" && type === "video") return { type: "video", comoNotaDeVideo: true };
  return { type };
}

/**
 * O que de fato sai pelo canal. Figurinha sem a capacidade vira imagem; nota de
 * vídeo sem a capacidade vira vídeo comum. Os outros tipos passam intactos.
 *
 * Figurinha que não é WEBP também vira imagem: `type = 'sticker'` chega pela
 * API e pelo MCP com qualquer arquivo, e o envio de figurinha não converte — um
 * PNG mandado como figurinha chega quebrado. É a mesma régua de
 * `aplicarEnviarComo`, aplicada a quem não passou por ela.
 */
export function tipoDoEnvioNoCanal<T extends string>(
  type: T,
  comoNotaDeVideo: boolean | null | undefined,
  capacidades: Pick<ChannelCapabilities, "figurinha" | "notaDeVideo">,
  mime: string | null | undefined,
): { type: T | "image"; comoNotaDeVideo: boolean } {
  if (type === "sticker" && (!capacidades.figurinha || !ehMimeDaFigurinha(mime))) {
    return { type: "image", comoNotaDeVideo: false };
  }
  return {
    type,
    comoNotaDeVideo: type === "video" && comoNotaDeVideo === true && capacidades.notaDeVideo,
  };
}

/**
 * Figurinha e nota de vídeo NÃO levam legenda no WhatsApp (como o áudio,
 * #3151). Quem monta as bolhas do passo usa isto para não pendurar o texto
 * num arquivo que o descartaria.
 */
export function midiaAceitaLegenda(midia: { type: string; comoNotaDeVideo?: boolean }): boolean {
  if (midia.type === "audio" || midia.type === "sticker") return false;
  return !(midia.type === "video" && midia.comoNotaDeVideo === true);
}
