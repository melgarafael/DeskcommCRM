/**
 * Webhook do provedor hospedado de QR (#4917, fatia F1): origem, leitura e
 * redação do corpo que vai para o arquivo.
 *
 * ─── A prova de origem é o token que o provedor repete no corpo ─────────────
 *
 * A documentação pública do provedor (referência de webhooks e `POST /webhook`)
 * NÃO publica cabeçalho de assinatura: o que ele envia é o envelope
 * `{ EventType, owner, token, BaseUrl, instanceName, message }`, com o token da
 * INSTÂNCIA repetido na raiz. O recorte F1 supunha um `x-uazapi-signature` que
 * não existe em nenhuma página — isso era invenção. A prova agora é a que o
 * provedor de fato oferece: o token do corpo comparado em tempo constante com
 * o token cifrado da sessão desta organização. Como o token é por instância,
 * ele autentica a entrega E diz de qual instância ela veio; o caminho da rota
 * ainda carrega o token aleatório da sessão (`webhook_path_token`).
 *
 * ─── O token do corpo NÃO pode ficar guardado ───────────────────────────────
 *
 * O envelope traz `token` em texto puro. O arquivo de webhook guarda o corpo
 * cru para investigação; por isso `sanitizarCorpoUazapi` remove esse campo
 * antes de qualquer persistência. Sem isso, quem lesse `webhook_events_log`
 * teria a credencial da instância.
 *
 * ─── Dois envelopes, o publicado e o antigo `event`/`data` ───────────────────
 *
 * O exemplo de "mensagem de texto recebida" da documentação publica o conteúdo
 * em `message.chatid`, `message.messageid`, `message.text` na raiz, com
 * `EventType: "messages"`. O parser cobre esse envelope (é o contrato do
 * provedor) e continua aceitando o formato `event`/`data` que o recorte antigo
 * exercitava, para não quebrar quem já tenha tráfego nesse dialeto.
 */
import { timingSafeEqual } from "node:crypto";

export interface UazapiMensagemRecebida {
  /** Id/nome da instância no provedor (`instanceName`/`owner` no envelope publicado). */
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
const EVENTOS_DE_MENSAGEM = new Set([
  "messages",
  "message",
  "messages.upsert",
  "message.upsert",
  "message.received",
]);

/**
 * A entrega veio de quem tem o token desta instância?
 *
 * O provedor não assina o corpo; ele repete o token da instância em `token` na
 * raiz do envelope. Comparação em tempo constante, falha fechada. Sem token no
 * corpo ou sem segredo da sessão, recusa.
 */
export function verifyUazapiOrigin(rawBody: string, secret: string | null): boolean {
  if (!secret) return false;
  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return false;
  }
  const raiz = objeto(payload);
  if (!raiz) return false;
  const token = typeof raiz.token === "string" && raiz.token.length > 0 ? raiz.token : null;
  if (!token) return false;
  const recebido = Buffer.from(token, "utf8");
  const esperado = Buffer.from(secret, "utf8");
  if (recebido.length !== esperado.length) return false;
  try {
    return timingSafeEqual(recebido, esperado);
  } catch {
    return false;
  }
}

const CHAVES_DE_SEGREDO = /^(token|admintoken|admin_token|authorization)$/i;

function redigirSegredos(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(redigirSegredos);
  const obj = objeto(v);
  if (!obj) return v;
  const out: Record<string, unknown> = {};
  for (const [chave, valor] of Object.entries(obj)) {
    out[chave] = CHAVES_DE_SEGREDO.test(chave) ? "[removido]" : redigirSegredos(valor);
  }
  return out;
}

/**
 * Corpo que pode ser persistido: o `token` da raiz (e qualquer campo de
 * credencial) sai antes de ir para `webhook_events_log`. Corpo que não é JSON
 * de objeto volta como veio — não há campo estruturado a redigir.
 */
export function sanitizarCorpoUazapi(rawBody: string): string {
  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return rawBody;
  }
  const raiz = objeto(payload);
  if (!raiz) return rawBody;
  return JSON.stringify(redigirSegredos(raiz));
}

/** Instância que originou o evento (para diagnósticos; a prova é o token). */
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
  return (
    texto(raiz.instanceName) ??
    texto(raiz.instance) ??
    texto(raiz.instanceId) ??
    texto(raiz.owner) ??
    texto(data?.instance) ??
    null
  );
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

  const evento = texto(raiz.EventType) ?? texto(raiz.event) ?? texto(raiz.type);
  if (!evento || !EVENTOS_DE_MENSAGEM.has(evento.toLowerCase())) {
    return { ok: false, motivo: "evento_sem_interesse" };
  }

  // Envelope publicado: `message` na raiz. Dialeto antigo: `data`.
  const data = objeto(raiz.data);
  const message = objeto(raiz.message) ?? data;
  if (!message) return { ok: false, motivo: "contrato_violado", campos: ["message"] };

  const key = objeto(message.key);
  if (message.fromMe === true || key?.fromMe === true) return { ok: false, motivo: "evento_sem_interesse" };
  if (message.wasSentByApi === true) return { ok: false, motivo: "evento_sem_interesse" };
  if (message.isGroup === true) return { ok: false, motivo: "evento_sem_interesse" };

  const instanceId =
    texto(raiz.instanceName) ??
    texto(raiz.instance) ??
    texto(raiz.instanceId) ??
    texto(raiz.owner) ??
    texto(message.instance);
  const externalId =
    texto(message.messageid) ?? texto(message.messageId) ?? texto(message.id) ?? texto(key?.id);
  const chatIdBruto =
    texto(message.chatid) ??
    texto(message.chatId) ??
    texto(key?.remoteJid) ??
    texto(message.from) ??
    texto(message.remoteJid) ??
    texto(message.sender);

  if (!instanceId || !externalId || !chatIdBruto) {
    const campos: string[] = [];
    if (!instanceId) campos.push("instance");
    if (!externalId) campos.push("id");
    if (!chatIdBruto) campos.push("chatid");
    return { ok: false, motivo: "contrato_violado", campos };
  }

  const digitos = telefoneDoChat(chatIdBruto);
  if (!digitos) return { ok: false, motivo: "evento_sem_interesse" };

  const conteudo = objeto(message.message);
  const extended = objeto(conteudo?.extendedTextMessage);
  const body =
    texto(message.text) ??
    texto(message.body) ??
    (typeof message.content === "string" ? texto(message.content) : null) ??
    texto(message.caption) ??
    texto(conteudo?.conversation) ??
    texto(extended?.text);

  if (!body) {
    // Mensagem sem texto (mídia, reação, localização) fica fora da F1. Se o
    // objeto nem parece mensagem, é contrato violado — a diferença importa para
    // quem investiga o fio.
    const tipo = texto(message.messageType);
    const temMidia =
      objeto(message.media) !== null ||
      objeto(conteudo?.imageMessage) !== null ||
      objeto(conteudo?.videoMessage) !== null ||
      objeto(conteudo?.audioMessage) !== null ||
      objeto(conteudo?.documentMessage) !== null ||
      objeto(conteudo?.stickerMessage) !== null ||
      (tipo !== null && !/^(conversation|extendedtextmessage|text)$/i.test(tipo)) ||
      texto(message.mediaType) !== null ||
      texto(message.mediaUrl) !== null;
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
      nome: texto(message.senderName) ?? texto(message.pushName) ?? texto(message.name),
      texto: body,
      sentAt: dataDoTimestamp(
        message.messageTimestamp ?? message.timestamp ?? message.momment ?? message.date,
      ),
    },
  };
}
