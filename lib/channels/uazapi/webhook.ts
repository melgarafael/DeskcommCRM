/**
 * Webhook do provedor hospedado de QR (#4917, fatia F1): assinatura e leitura.
 *
 * O provedor assina o corpo cru com HMAC-SHA256 usando o segredo da sessão, no
 * cabeçalho `x-uazapi-signature` (aceita o prefixo `sha256=`). A verificação é
 * falha fechada e mora aqui, como nos outros canais, para a rota genérica de
 * webhook continuar sem saber de quem é o payload.
 *
 * O parser é PURO e devolve só o que interessa a uma mensagem de TEXTO recebida
 * de pessoa (não grupo, não eco do nosso envio). Mídia, grupo, reação, edição e
 * aviso de status ficam fora desta fatia e são ignorados com 200 — o provedor
 * não deve reentregar evento que este recorte nunca vai processar.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export const UAZAPI_SIGNATURE_HEADER = "x-uazapi-signature";

export function verifyUazapiSignature(
  rawBody: string,
  assinatura: string | null,
  secret: string | null,
): boolean {
  if (!assinatura || !secret) return false;
  const esperada = createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
  const recebida = assinatura.replace(/^sha256=/i, "").trim().toLowerCase();
  if (recebida.length !== esperada.length) return false;
  try {
    return timingSafeEqual(Buffer.from(recebida, "hex"), Buffer.from(esperada, "hex"));
  } catch {
    return false;
  }
}

export interface UazapiMensagemRecebida {
  /** Id da instância no provedor — tem de casar com `channel_sessions.uazapi_instance_id`. */
  instanceId: string;
  /** Id da mensagem no provedor; é o `messages.external_id`. */
  externalId: string;
  /** Telefone do remetente em E.164 (`+…`). */
  telefone: string;
  /** Chat/JID normalizado para o contato (`<dígitos>@c.us`). */
  chatId: string;
  /** Nome de perfil de quem mandou, quando o payload trouxe. */
  nome: string | null;
  texto: string;
  /** Instante ISO da mensagem, quando legível; `null` deixa a ingestão usar o agora. */
  sentAt: string | null;
}

export type LeituraDoEventoUazapi =
  | { ok: true; mensagem: UazapiMensagemRecebida }
  | { ok: false; motivo: "evento_sem_interesse" | "contrato_violado"; campos?: string[] };

function objeto(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function texto(v: unknown): string | null {
  return typeof v === "string" && v.trim().length > 0 ? v.trim() : null;
}

/** Eventos que trazem mensagem recebida neste provedor. */
const EVENTOS_DE_MENSAGEM = new Set(["message", "messages.upsert", "message.upsert", "message.received"]);

/** Instância que originou o evento — usada para casar o payload com a sessão. */
export function instanciaDoPayloadUazapi(rawBody: string): string | null {
  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return null;
  }
  const raiz = objeto(payload);
  if (!raiz) return null;
  const data = objeto(raiz.data);
  return texto(raiz.instance) ?? texto(raiz.instanceId) ?? texto(data?.instance) ?? null;
}

/** Timestamp em segundos, milissegundos ou nanossegundos vira ISO; nunca lança. */
function dataDoTimestamp(v: unknown): string | null {
  if (typeof v === "number" && Number.isFinite(v) && v > 0) {
    const ms = v >= 1e16 ? v / 1e6 : v >= 1e11 ? v : v * 1000;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  if (typeof v === "string" && v.trim()) {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  return null;
}

function telefoneDoChat(chatId: string): string | null {
  if (chatId.endsWith("@g.us")) return null;
  // @lid é identidade opaca sem telefone: esta fatia não casa contato por lid.
  if (chatId.endsWith("@lid")) return null;
  const semSufixo = chatId.split("@")[0]?.replace(/^\+/, "") ?? "";
  const digitos = semSufixo.replace(/\D/g, "");
  if (!/^\d{8,15}$/.test(digitos)) return null;
  return digitos;
}

export function lerEventoUazapi(payload: unknown): LeituraDoEventoUazapi {
  const raiz = objeto(payload);
  if (!raiz) return { ok: false, motivo: "contrato_violado", campos: ["payload"] };

  const evento = texto(raiz.event) ?? texto(raiz.type);
  if (!evento || !EVENTOS_DE_MENSAGEM.has(evento.toLowerCase())) {
    return { ok: false, motivo: "evento_sem_interesse" };
  }

  const data = objeto(raiz.data);
  if (!data) return { ok: false, motivo: "contrato_violado", campos: ["data"] };

  const key = objeto(data.key);
  if (data.fromMe === true || key?.fromMe === true) return { ok: false, motivo: "evento_sem_interesse" };

  const instanceId = texto(raiz.instance) ?? texto(raiz.instanceId) ?? texto(data.instance);
  const externalId =
    texto(data.id) ?? texto(data.messageid) ?? texto(data.messageId) ?? texto(key?.id);
  const chatIdBruto =
    texto(data.chatid) ??
    texto(data.chatId) ??
    texto(key?.remoteJid) ??
    texto(data.from) ??
    texto(data.remoteJid);

  if (!instanceId || !externalId || !chatIdBruto) {
    const campos: string[] = [];
    if (!instanceId) campos.push("instance");
    if (!externalId) campos.push("id");
    if (!chatIdBruto) campos.push("chatid");
    return { ok: false, motivo: "contrato_violado", campos };
  }

  const digitos = telefoneDoChat(chatIdBruto);
  if (!digitos) return { ok: false, motivo: "evento_sem_interesse" };

  const mensagem = objeto(data.message);
  const extended = objeto(mensagem?.extendedTextMessage);
  const body =
    texto(data.text) ??
    texto(data.body) ??
    texto(data.content) ??
    texto(data.caption) ??
    texto(mensagem?.conversation) ??
    texto(extended?.text);

  if (!body) {
    // Mensagem sem texto (mídia, reação, localização) fica fora da F1. Se o
    // objeto nem parece mensagem, é contrato violado — a diferença importa para
    // quem investiga o fio.
    const temMidia =
      objeto(data.media) !== null ||
      objeto(mensagem?.imageMessage) !== null ||
      objeto(mensagem?.videoMessage) !== null ||
      objeto(mensagem?.audioMessage) !== null ||
      objeto(mensagem?.documentMessage) !== null ||
      objeto(mensagem?.stickerMessage) !== null ||
      texto(data.mediaType) !== null ||
      texto(data.mediaUrl) !== null;
    if (temMidia) return { ok: false, motivo: "evento_sem_interesse" };
    return { ok: false, motivo: "contrato_violado", campos: ["texto"] };
  }

  return {
    ok: true,
    mensagem: {
      instanceId,
      externalId,
      telefone: `+${digitos}`,
      chatId: `${digitos}@c.us`,
      nome: texto(data.senderName) ?? texto(data.pushName) ?? texto(data.name),
      texto: body,
      sentAt: dataDoTimestamp(data.messageTimestamp ?? data.timestamp ?? data.momment ?? data.date),
    },
  };
}
