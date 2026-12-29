/**
 * Adapter FZAP — instância própria de WhatsApp por REST.
 *
 * Tradutor só: credencial, endereço e dialeto dos endpoints nativos. Janela,
 * cap, retry e throttle pertencem à cadeia `before_send` e não moram aqui.
 */
import { fetchNoEnderecoConferido } from "@/lib/automation/outbound-fetch";
import { assertDestinoResolvidoSeguro } from "@/lib/automation/outbound-ip";
import { credenciaisDaInstanciaFzap, type CredenciaisFzap } from "@/lib/channels/fzap/credentials";
import { fzapRequest, type FzapResult } from "@/lib/channels/fzap/http";
import { lerMidiaComTeto } from "@/lib/messaging/media/ler-midia-com-teto";
import type { FetchedMedia } from "@/lib/messaging/media/types";
import { createAdminClient } from "@/lib/supabase/admin";

import type {
  ChannelAdapter,
  ChannelHealth,
  ChannelTenantScope,
  OutboundEnvelope,
  RecipientInput,
} from "../types";
import { toE164Digits } from "./meta-cloud";

const PREFIXO_MIDIA_FZAP = "fzap-media:";
const MEDIA_TIMEOUT_MS = 20_000;

function semSegredo(texto: string, creds: Pick<CredenciaisFzap, "token" | "baseUrl">): string {
  let limpo = texto;
  if (creds.token) limpo = limpo.split(creds.token).join("[redigido]");
  if (creds.baseUrl) limpo = limpo.split(creds.baseUrl).join("[redigido]");
  return limpo.slice(0, 200);
}

function erroDoEnvio(r: Extract<FzapResult<unknown>, { ok: false }>, creds: CredenciaisFzap): Error {
  const detalhe = semSegredo(r.detalhe, creds);
  if (r.status === 429 || r.motivo === "desacelerar") return new Error(`fzap_throttled: ${detalhe}`);
  if (
    r.status === 401 ||
    r.status === 403 ||
    r.status === 409 ||
    r.motivo === "credencial" ||
    r.motivo === "desconectado"
  ) {
    return new Error(`fzap_not_configured: ${detalhe}`);
  }
  return new Error(`fzap_error: ${detalhe}`);
}

async function credenciais(input: ChannelTenantScope & { sessionRef: string }): Promise<CredenciaisFzap> {
  const creds = await credenciaisDaInstanciaFzap(createAdminClient(), {
    organizationId: input.organizationId,
    sessionRef: input.sessionRef,
  });
  if (!creds) throw new Error("fzap_not_configured: sem_credencial_para_a_sessao");
  return creds;
}

function payloadDoEnvio(envelope: OutboundEnvelope, phone: string): { path: string; body: Record<string, unknown> } {
  if (envelope.kind === "text") {
    const body = envelope.body?.trim();
    if (!body) throw new Error("fzap_error: corpo_vazio");
    return { path: "/chat/send/text", body: { phone, body: envelope.body } };
  }
  if (envelope.kind === "contact" || envelope.kind === "location" || envelope.kind === "sticker" || envelope.kind === "template") {
    throw new Error("fzap_error: tipo_nao_suportado");
  }
  const media = envelope.media;
  if (!media) throw new Error("fzap_error: midia_ausente");

  switch (envelope.kind) {
    case "image":
      return {
        path: "/chat/send/image",
        body: {
          phone,
          image: media.url,
          ...(media.caption ? { caption: media.caption } : {}),
          ...(media.mime ? { mimeType: media.mime } : {}),
          ...(media.filename ? { fileName: media.filename } : {}),
        },
      };
    case "audio":
      // PTT é nota de voz: OGG/Opus, sem legenda.
      return { path: "/chat/send/audio", body: { phone, audio: media.url, ptt: true } };
    case "document":
      return {
        path: "/chat/send/document",
        body: {
          phone,
          document: media.url,
          ...(media.filename ? { fileName: media.filename } : {}),
          ...(media.mime ? { mimeType: media.mime } : {}),
          ...(media.caption ? { caption: media.caption } : {}),
        },
      };
    case "video":
      return {
        path: "/chat/send/video",
        body: { phone, video: media.url, ...(media.caption ? { caption: media.caption } : {}) },
      };
    default:
      throw new Error("fzap_error: tipo_nao_suportado");
  }
}

/**
 * Marca como lidas as mensagens do envelope no chat resolvido. Melhor esforço:
 * a mensagem já saiu, e falha de leitura nunca custa o envio.
 */
async function marcarLidas(
  creds: CredenciaisFzap,
  chat: string,
  messageIds: readonly string[],
): Promise<void> {
  try {
    await fzapRequest({
      baseUrl: creds.baseUrl,
      auth: { kind: "instance", token: creds.token },
      method: "POST",
      path: "/chat/markread",
      body: { id: [...messageIds], chat },
    });
  } catch {
    // melhor esforço
  }
}

function mimeDaResposta(res: Response, hintMime?: string | null): string {
  const doHeader = res.headers.get("content-type")?.split(";")[0]?.trim();
  return doHeader || hintMime || "application/octet-stream";
}

async function baixarMidiaFzap(
  creds: CredenciaisFzap,
  messageId: string,
  hintMime?: string | null,
): Promise<FetchedMedia> {
  const destino = `${creds.baseUrl}/chat/messages/${encodeURIComponent(messageId)}/media`;
  // A forma exata da resposta do endpoint (binário vs JSON) será congelada na
  // Task 12 com amostra viva; hoje o contrato lido é corpo binário.
  let res: Response;
  try {
    const url = new URL(destino);
    const enderecos = await assertDestinoResolvidoSeguro(url.hostname);
    res = await fetchNoEnderecoConferido(
      url,
      {
        method: "GET",
        headers: { token: creds.token, Accept: "*/*" },
        signal: AbortSignal.timeout(MEDIA_TIMEOUT_MS),
        redirect: "manual",
      },
      enderecos,
    );
  } catch (err) {
    const detalhe = semSegredo(err instanceof Error ? err.message : "erro_desconhecido", creds);
    throw new Error(`fzap_media_failed: ${detalhe}`.trim());
  }
  if (res.status >= 300 && res.status < 400) {
    await res.body?.cancel().catch(() => undefined);
    throw new Error("fzap_media_failed: redirect_recusado");
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    throw new Error(`fzap_media_failed: ${res.status}`);
  }
  return { buffer: await lerMidiaComTeto(res), mime: mimeDaResposta(res, hintMime) };
}

async function baixarMidiaExterna(
  creds: CredenciaisFzap,
  urlTexto: string,
  hintMime?: string | null,
): Promise<FetchedMedia> {
  let url: URL;
  try {
    url = new URL(urlTexto);
  } catch {
    throw new Error("fzap_media_failed: url_invalida");
  }
  if (url.protocol !== "https:") throw new Error("fzap_media_failed: url_invalida");
  let res: Response;
  try {
    const enderecos = await assertDestinoResolvidoSeguro(url.hostname);
    res = await fetchNoEnderecoConferido(
      url,
      { method: "GET", signal: AbortSignal.timeout(MEDIA_TIMEOUT_MS), redirect: "manual" },
      enderecos,
    );
  } catch (err) {
    const detalhe = semSegredo(err instanceof Error ? err.message : "erro_desconhecido", creds);
    throw new Error(`fzap_media_failed: ${detalhe}`.trim());
  }
  if (res.status >= 300 && res.status < 400) {
    await res.body?.cancel().catch(() => undefined);
    throw new Error("fzap_media_failed: redirect_recusado");
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    throw new Error(`fzap_media_failed: ${res.status}`);
  }
  return { buffer: await lerMidiaComTeto(res), mime: mimeDaResposta(res, hintMime) };
}

export const fzapAdapter: ChannelAdapter = {
  provider: "fzap",

  resolveRecipient(input: RecipientInput): string | null {
    if (input.isGroup) return null;
    if (!input.phoneNumber) return null;
    const digits = toE164Digits(input.phoneNumber);
    return digits.length > 0 ? digits : null;
  },

  isConfigured(): boolean {
    return true;
  },

  codes: {
    notConfigured: "fzap_not_configured",
    sendFailed: "fzap_error",
    unknownError: "fzap_unknown",
    throttled: "fzap_throttled",
  },

  async send(envelope: OutboundEnvelope): Promise<{ externalId: string | null }> {
    const creds = await credenciais(envelope);
    const phone = toE164Digits(envelope.to);
    if (!phone) throw new Error("fzap_error: destinatario_invalido");
    const { path, body } = payloadDoEnvio(envelope, phone);
    await envelope.beforeSend?.();

    const res = await fzapRequest<{ id?: unknown } | null>({
      baseUrl: creds.baseUrl,
      auth: { kind: "instance", token: creds.token },
      method: "POST",
      path,
      body,
    });
    if (!res.ok) throw erroDoEnvio(res, creds);

    const id = res.data && typeof res.data === "object" ? res.data.id : undefined;
    if (typeof id !== "string" || id.length === 0) throw new Error("fzap_send_without_id");

    if (envelope.readExternalIds?.length) {
      void marcarLidas(creds, `${phone}@s.whatsapp.net`, envelope.readExternalIds);
    }

    return { externalId: id };
  },

  async sendReaction(input: ChannelTenantScope & {
    sessionRef: string;
    recipient: string | null;
    externalId: string;
    emoji: string;
  }): Promise<{ externalId: string | null }> {
    const creds = await credenciais(input);
    const phone = input.recipient ? toE164Digits(input.recipient) : "";
    if (!phone) throw new Error("fzap_error: destinatario_invalido");
    const res = await fzapRequest({
      baseUrl: creds.baseUrl,
      auth: { kind: "instance", token: creds.token },
      method: "POST",
      path: "/chat/react",
      body: { phone, body: input.emoji || "remove", id: input.externalId },
    });
    if (!res.ok) throw erroDoEnvio(res, creds);
    return { externalId: null };
  },

  async checkHealth(input: ChannelTenantScope & { sessionRef: string }): Promise<ChannelHealth> {
    const admin = createAdminClient();
    let creds: CredenciaisFzap | null;
    try {
      creds = await credenciaisDaInstanciaFzap(admin, {
        organizationId: input.organizationId,
        sessionRef: input.sessionRef,
      });
    } catch (err) {
      return {
        reachable: false,
        status: null,
        detail: (err instanceof Error ? err.message : "erro_desconhecido").slice(0, 200),
      };
    }
    if (!creds) return { reachable: false, status: null, detail: "sem_credencial_para_a_sessao" };

    const res = await fzapRequest<{ connected?: unknown; loggedIn?: unknown } | null>({
      baseUrl: creds.baseUrl,
      auth: { kind: "instance", token: creds.token },
      method: "GET",
      path: "/session/status",
    });
    if (!res.ok) {
      if (
        res.status === 401 ||
        res.status === 403 ||
        res.status === 422 ||
        res.motivo === "credencial"
      ) {
        return { reachable: true, status: "FAILED", detail: null };
      }
      const detalhe = semSegredo(res.detalhe, creds) || null;
      return { reachable: false, status: null, detail: detalhe };
    }

    const data = res.data && typeof res.data === "object" ? res.data : {};
    if (data.loggedIn === true) return { reachable: true, status: "WORKING", detail: null };
    if (data.connected === true) return { reachable: true, status: "STARTING", detail: null };
    return { reachable: true, status: "STOPPED", detail: null };
  },

  async fetchInboundMedia(input: ChannelTenantScope & {
    sessionRef: string;
    url: string;
    hintMime?: string | null;
  }): Promise<FetchedMedia> {
    if (input.url.startsWith(PREFIXO_MIDIA_FZAP)) {
      const messageId = input.url.slice(PREFIXO_MIDIA_FZAP.length);
      if (!messageId) throw new Error("fzap_media_failed: mensagem_ausente");
      const creds = await credenciais(input);
      return baixarMidiaFzap(creds, messageId, input.hintMime);
    }
    if (input.url.startsWith("https://")) {
      const creds = await credenciais(input);
      return baixarMidiaExterna(creds, input.url, input.hintMime);
    }
    throw new Error("fzap_media_failed: url_nao_suportada");
  },
};
