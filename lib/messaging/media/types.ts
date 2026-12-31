/**
 * Tipos canônicos de mídia do messaging — camada provider-agnóstica.
 * Hoje só o WAHA produz mídia; a Meta Cloud API (futura) implementa a mesma
 * interface de fetch e o resto do sistema não muda (spec Onda 0).
 */

export const MAX_MEDIA_BYTES = 52_428_800; // 50MB — espelha file_size_limit do bucket

/**
 * O MESMO teto em MB, para as frases que a pessoa lê. Escrito uma vez porque a
 * régua do produto é 1 MB = 1024² bytes — a definição que o relatório da #5305
 * pede para não deixar ambígua ("50 MB aceito, 51 MB recusado").
 */
export const MAX_MEDIA_MB = MAX_MEDIA_BYTES / (1024 * 1024);

/**
 * A frase da recusa de anexo — a CHAVE do dicionário, escrita uma vez.
 *
 * LITERAL, e não template com `MAX_MEDIA_MB`: `traduzir()` usa a frase em
 * português como chave, e chave montada em runtime não está em dicionário
 * nenhum — quem escolheu espanhol receberia português
 * (tests/unit/i18n-espanhol-cobre-a-tela.test.ts). O número aparece escrito
 * aqui; `tests/unit/anexo-de-50-mb.test.ts` reprova quem mexer em
 * `MAX_MEDIA_BYTES` sem atualizar esta frase, e é essa amarração que impede as
 * duas de divergirem em silêncio.
 */
export const MENSAGEM_ACIMA_DO_ANEXO = "O arquivo excede o limite de 50 MB.";

/**
 * A régua de recusa, usada pela TELA antes de subir e pelo SERVIDOR antes de
 * gravar. Uma função só porque duas cópias divergiriam no dia em que o teto
 * mudasse — e o sintoma seria o de sempre: a tela aceita e o envio falha.
 * `null` = o arquivo pode subir.
 *
 * Quem mostra a frase na tela passa a CHAVE LITERAL para `t()`
 * (`t("O arquivo excede o limite de 50 MB.")`), não o retorno desta função: o
 * guarda de i18n reprova `t()` sobre valor de runtime, e o retorno é runtime.
 * O teste da régua amarra os dois — o retorno e a chave do dicionário são a
 * mesma string.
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
 *
 * NÃO é uma recusa de UPLOAD: o anexo entre 16 e 50 MB continua subindo e
 * ficando no CRM; quem recusa é o canal, no envio (#4422 mediu 86 MB saindo).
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
  "application/x-zip-compressed": "zip",
  "application/vnd.rar": "rar",
  "application/x-rar-compressed": "rar",
  "application/x-rar": "rar",
  "application/x-7z-compressed": "7z",
  "application/x-tar": "tar",
  "application/gzip": "gz",
  "application/x-gzip": "gz",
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
