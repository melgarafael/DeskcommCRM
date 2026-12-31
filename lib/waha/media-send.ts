/**
 * Plano de envio de mídia WAHA por tipo de mensagem (Onda 2). Puro — o
 * WahaClient executa. sendVoice: WhatsApp só aceita OGG/OPUS; convert:true
 * pede conversão ao WAHA (contingência NOWEB Core registrada no plano).
 */
export interface OutboundMedia {
  url: string;
  mime: string;
  filename?: string | null;
  caption?: string | null;
  /**
   * Vídeo como NOTA DE VÍDEO (o "vídeo bolinha"): `asNote` do `sendVideo`, que
   * o NOWEB grava como `ptv`. Sem legenda — o WhatsApp não mostra legenda na
   * bolinha. Ausente = vídeo comum, byte a byte como antes.
   */
  comoNotaDeVideo?: boolean | null;
}

export interface WahaSendPlan {
  endpoint: "sendImage" | "sendVideo" | "sendVoice" | "sendFile" | "sendSticker";
  payload: Record<string, unknown>;
}

export function wahaSendPlanFor(kind: string, media: OutboundMedia): WahaSendPlan {
  const file: Record<string, unknown> = { url: media.url, mimetype: media.mime };
  if (media.filename) file.filename = media.filename;

  switch (kind) {
    case "image":
      return { endpoint: "sendImage", payload: { file, ...(media.caption ? { caption: media.caption } : {}) } };
    case "sticker":
      // Figurinha: `POST /api/sendSticker`. Sem legenda — o WhatsApp não tem.
      return { endpoint: "sendSticker", payload: { file } };
    case "video":
      if (media.comoNotaDeVideo) {
        return { endpoint: "sendVideo", payload: { file, convert: true, asNote: true } };
      }
      return {
        endpoint: "sendVideo",
        payload: { file, convert: true, ...(media.caption ? { caption: media.caption } : {}) },
      };
    case "audio":
      return { endpoint: "sendVoice", payload: { file, convert: true } };
    default:
      return { endpoint: "sendFile", payload: { file, ...(media.caption ? { caption: media.caption } : {}) } };
  }
}
