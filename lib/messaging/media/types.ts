/**
 * Tipos canônicos de mídia do messaging — camada provider-agnóstica.
 * Hoje só o WAHA produz mídia; a Meta Cloud API (futura) implementa a mesma
 * interface de fetch e o resto do sistema não muda (spec Onda 0).
 */

export const MAX_MEDIA_BYTES = 104_857_600; // 100 MiB — espelha file_size_limit dos buckets (migration 9595)

/**
 * O MESMO teto em MB, para as frases que a pessoa lê. Escrito uma vez porque a
 * régua do produto é 1 MB = 1024² bytes — a definição que o relatório da #5305
 * pede para não deixar ambígua ("100 MB aceito, 101 MB recusado").
 */
export const MAX_MEDIA_MB = MAX_MEDIA_BYTES / (1024 * 1024);

/**
 * A frase do guard de CORPO (`lerCorpoComTeto`), antes de o multipart ser lido:
 * o teto é o mesmo, e a chave do dicionário é esta string literal.
 *
 * LITERAL, e não template com `MAX_MEDIA_MB`: `traduzir()` usa a frase em
 * português como chave, e chave montada em runtime não está em dicionário
 * nenhum — quem escolheu espanhol receberia português
 * (tests/unit/i18n-espanhol-cobre-a-tela.test.ts). O número aparece escrito
 * aqui uma vez; `tests/unit/anexo-de-100-mb.test.ts` reprova quem subir
 * `MAX_MEDIA_BYTES` sem atualizar esta frase.
 */
export const MENSAGEM_ACIMA_DO_TETO = "Arquivo acima de 100MB.";

/** A frase da recusa de anexo — mesma regra de literal da de cima. */
export const MENSAGEM_ACIMA_DO_ANEXO = "O arquivo excede o limite de 100 MB.";

/**
 * A régua de recusa, usada pelo CLIENTE antes de subir e pelo SERVIDOR antes de
 * gravar. Uma função só porque duas cópias divergiriam no dia em que o teto
 * mudasse — e o sintoma seria o de sempre: a tela aceita e o envio falha.
 * `null` = o arquivo pode subir.
 */
export function recusaDeAnexoGrande(sizeBytes: number): string | null {
  if (sizeBytes <= MAX_MEDIA_BYTES) return null;
  return MENSAGEM_ACIMA_DO_ANEXO;
}

/**
 * O teto de VÍDEO que o WhatsApp entrega: 16 MB (#5326).
 *
 * É o número do TERCEIRO (quem recebe), não um gosto nosso nem o teto do bucket:
 * acima dele o envio falha no provider, depois de o arquivo já ter sido assinado
 * e copiado. Mora aqui, ao lado de `MAX_MEDIA_BYTES`, porque é a MESMA família —
 * o teto de mídia do canal — e um segundo literal para a mesma regra divergiria
 * em silêncio (o material da empresa e a abordagem com vídeo passam a ler daqui).
 */
export const MAX_VIDEO_BYTES = 16 * 1024 * 1024;

export interface FetchedMedia {
  buffer: Buffer;
  mime: string;
}

export class MediaTooLargeError extends Error {
  constructor() {
    super(`media exceeds ${MAX_MEDIA_BYTES} bytes`);
    this.name = "MediaTooLargeError";
  }
}

const MIME_EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "video/mp4": "mp4",
  "application/mp4": "mp4", // WAHA/NOWEB anuncia vídeo do WhatsApp com esse mime
  "video/3gpp": "3gp",
  "audio/ogg": "ogg",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "audio/aac": "aac",
  "audio/amr": "amr",
  "audio/webm": "webm",
  "application/pdf": "pdf",
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.ms-excel": "xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.ms-powerpoint": "ppt",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "text/plain": "txt",
  "text/csv": "csv",
  "application/zip": "zip",
  "application/xml": "xml",
  "text/xml": "xml",
};

export function extFromMime(mime: string): string {
  const base = (mime ?? "").split(";")[0]!.trim().toLowerCase();
  return MIME_EXT[base] ?? "bin";
}

/** Path canônico no bucket whatsapp-media: {org}/{conversa}/{mensagem}.{ext} */
export function storagePathFor(
  orgId: string,
  conversationId: string,
  messageId: string,
  mime: string,
): string {
  return `${orgId}/${conversationId}/${messageId}.${extFromMime(mime)}`;
}
