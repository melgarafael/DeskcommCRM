import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";

import { encontrarContatoPorTelefone } from "../contato-por-telefone";
import { marcarConversaComMensagem } from "../marcar-conversa";
import { canonicalPhoneBR } from "../phone-variants";
import { aplicarEfeitosPosEntrada } from "../pos-entrada";
import { gravarReacaoDeMensagem } from "../reacao";
import type { FzapEnvelope } from "./webhook";

export const CANAL_FZAP = "whatsapp";

export function telefoneDoJid(jid: string | null | undefined): string | null {
  if (!jid) return null;
  const [local, dominio] = jid.trim().split("@");
  if (!local || !dominio) return null;
  if (dominio !== "s.whatsapp.net" && dominio !== "c.us") return null;
  const digitos = local.split(":")[0]!.replace(/[^0-9]/g, "");
  if (digitos.length < 7) return null;
  return `+${digitos}`;
}

export interface MensagemFzap {
  id: string;
  chatJid: string;
  autorJid: string;
  fromMe: boolean;
  texto: string | null;
  tipo: "text" | "image" | "audio" | "video" | "document" | "reaction";
  mime: string | null;
  fileName: string | null;
  base64: string | null;
  url: string | null;
  legenda: string | null;
  timestamp: string;
  alvoId?: string | null;
}

export interface ResultadoFzap {
  status: "ingested" | "duplicate" | "ignored";
  conversationId?: string;
  messageId?: string;
  reason?: string;
}

function obj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

function dataIso(timestamp: unknown, agora = new Date()): string {
  if (typeof timestamp === "number" && Number.isFinite(timestamp)) {
    const segundos = timestamp > 1e12 ? timestamp / 1000 : timestamp;
    const d = new Date(segundos * 1000);
    return Number.isNaN(d.getTime()) ? agora.toISOString() : d.toISOString();
  }
  if (typeof timestamp === "string" && !Number.isNaN(Date.parse(timestamp))) {
    return new Date(timestamp).toISOString();
  }
  return agora.toISOString();
}

export function extrairMensagemFzap(
  evento: Record<string, unknown>,
  extras: Record<string, unknown>,
): MensagemFzap | null {
  const info = obj(evento.Info) ?? obj(evento.info);
  const message = obj(evento.Message) ?? obj(evento.message);
  if (!info || !message) return null;
  const chatJid = str(info.Chat) ?? str(info.chat);
  if (!chatJid || !telefoneDoJid(chatJid)) return null; // grupos/newsletters fora da v1
  const id = str(info.ID) ?? str(info.id) ?? str(evento.id);
  if (!id) return null;
  const fromMe = Boolean(info.IsFromMe ?? info.fromMe);
  const autorJid = str(info.Sender) ?? str(info.sender) ?? chatJid;
  const timestamp = dataIso(info.Timestamp ?? info.timestamp ?? extras.timestamp);
  const base = { id, chatJid, autorJid, fromMe, timestamp };
  const midia = (tipo: MensagemFzap["tipo"], campo: Record<string, unknown>) => ({
    ...base,
    tipo,
    texto: str(campo.caption) ?? null,
    legenda: str(campo.caption) ?? null,
    mime: str(campo.mimetype) ?? str(extras.mimeType),
    fileName: str(campo.fileName) ?? str(extras.fileName),
    base64: str(extras.base64),
    url: str(extras.downloadURL) ?? str(extras.url),
  });

  if (message.conversation !== undefined) {
    return {
      ...base,
      tipo: "text",
      texto: str(message.conversation),
      legenda: null,
      mime: null,
      fileName: null,
      base64: null,
      url: null,
    };
  }
  const extended = obj(message.extendedTextMessage);
  if (extended) {
    return {
      ...base,
      tipo: "text",
      texto: str(extended.text),
      legenda: null,
      mime: null,
      fileName: null,
      base64: null,
      url: null,
    };
  }
  const img = obj(message.imageMessage);
  if (img) return midia("image", img);
  const aud = obj(message.audioMessage);
  if (aud) return midia("audio", aud);
  const doc = obj(message.documentMessage);
  if (doc) return midia("document", doc);
  const vid = obj(message.videoMessage);
  if (vid) return midia("video", vid);
  const react = obj(message.reactionMessage);
  if (react) {
    const key = obj(react.key);
    return {
      ...base,
      tipo: "reaction",
      texto: str(react.text),
      legenda: null,
      mime: null,
      fileName: null,
      base64: null,
      url: null,
      alvoId: key ? (str(key.ID) ?? str(key.id)) : null,
    };
  }
  return null;
}

async function contatoDoTelefone(admin: SupabaseClient, organizationId: string, telefone: string): Promise<string> {
  const existente = await encontrarContatoPorTelefone(admin, organizationId, telefone);
  if (existente) return existente.id;

  const phone = canonicalPhoneBR(telefone);
  const { data, error } = await admin
    .from("contacts")
    .insert({
      organization_id: organizationId,
      phone_number: phone,
      source: CANAL_FZAP,
      consent: {},
      tags: [],
      source_metadata: { fzap_from: telefone },
    })
    .select("id")
    .single();

  // Corrida perdida contra outra entrada do mesmo número (`uniq_contacts_org_phone`).
  if (error?.code === "23505") {
    const vencedor = await encontrarContatoPorTelefone(admin, organizationId, telefone);
    if (!vencedor) throw new Error("fzap_contact_race_failed");
    return vencedor.id;
  }
  if (error || !data) throw new Error(`fzap_contact_create_failed: ${error?.code ?? ""}`.trim());
  return (data as { id: string }).id;
}

async function conversaDoFzap(
  admin: SupabaseClient,
  input: { organizationId: string; contactId: string; channelSessionId: string },
): Promise<string> {
  const { data, error } = await admin.rpc("fn_upsert_wa_conversation" as never, {
    p_org: input.organizationId,
    p_contact: input.contactId,
    p_session: input.channelSessionId,
  } as never);
  if (error || !data) throw new Error("fzap_conversation_upsert_failed");
  return data as string;
}

function referenciaDeMidia(id: string): string {
  return `fzap-media:${id}`;
}

async function pedirPersistenciaDaMidia(
  admin: SupabaseClient,
  input: { organizationId: string; conversationId: string; messageId: string },
): Promise<void> {
  const { error } = await admin.rpc("emit_event" as never, {
    p_event_type: "media.persist_requested",
    p_entity_kind: "message",
    p_entity_id: input.messageId,
    p_payload: { message_id: input.messageId, conversation_id: input.conversationId },
    p_metadata: { source: "fzap_webhook" },
    p_organization_id: input.organizationId,
  } as never);
  if (error) {
    logger.warn("[fzap] emit media.persist_requested falhou", {
      message_id: input.messageId,
      detail: error.message,
    });
  }
}

export async function ingerirMensagemFzap(
  admin: SupabaseClient,
  input: { organizationId: string; channelSessionId: string; msg: MensagemFzap },
): Promise<ResultadoFzap> {
  const { organizationId, channelSessionId, msg } = input;
  if (msg.tipo === "reaction") {
    const alvo = msg.alvoId ?? null;
    if (!alvo) return { status: "ignored", reason: "reacao_sem_alvo" };
    const r = await gravarReacaoDeMensagem(admin, {
      organizationId,
      channelSessionId,
      externalId: msg.id,
      alvoExternalId: alvo,
      candidatosDoAlvo: [alvo, `me:${alvo}`, `fzap:${alvo}`],
      sufixoDoAlvo: null,
      emoji: msg.texto,
      author: msg.autorJid,
      direction: msg.fromMe ? "outbound" : "inbound",
      sentAt: msg.timestamp,
      sentVia: msg.fromMe ? "user" : null,
      canal: "fzap",
    });
    if (r.status === "duplicada") return { status: "duplicate" };
    if (r.status === "gravada") {
      return { status: "ingested", conversationId: r.conversationId, messageId: r.messageId ?? undefined };
    }
    if (r.status === "removida") return { status: "ingested", conversationId: r.conversationId };
    return { status: "ignored", reason: r.status === "sem_alvo" ? "reacao_sem_alvo" : "reacao_falhou" };
  }

  const remetente = msg.fromMe ? msg.chatJid : msg.autorJid;
  const telefone = telefoneDoJid(remetente);
  if (!telefone) return { status: "ignored", reason: "remetente_sem_telefone" };
  const contactId = await contatoDoTelefone(admin, organizationId, telefone);
  const conversationId = await conversaDoFzap(admin, { organizationId, contactId, channelSessionId });

  const temMidia = msg.tipo !== "text";
  const { data, error } = await admin
    .from("messages")
    .insert({
      organization_id: organizationId,
      conversation_id: conversationId,
      contact_id: contactId,
      channel_session_id: channelSessionId,
      external_id: msg.id,
      direction: msg.fromMe ? "outbound" : "inbound",
      status: msg.fromMe ? "sent" : "delivered",
      sent_at: msg.timestamp,
      type: msg.tipo,
      body: temMidia ? (msg.legenda ?? null) : msg.texto,
      ...(temMidia
        ? {
            media_url: msg.base64
              ? `data:${msg.mime ?? "application/octet-stream"};base64,${msg.base64}`
              : msg.url
                ? referenciaDeMidia(msg.id)
                : null,
            media_mime: msg.mime,
            metadata: {
              ...(msg.fileName ? { file_name: msg.fileName } : {}),
              ...(msg.url ? { fzap_media_url: msg.url } : {}),
              ...(msg.base64 ? { fzap_media_inline: true } : {}),
            },
          }
        : { metadata: {} }),
    })
    .select("id")
    .maybeSingle();
  // Reentrega do mesmo evento: `unique (organization_id, external_id)`.
  if (error?.code === "23505") return { status: "duplicate", conversationId };
  if (error || !data) throw new Error(`fzap_ingest_insert_failed: ${error?.message ?? "sem id"}`);
  const messageId = (data as { id: string }).id;

  if (temMidia && msg.url && !msg.base64) {
    await pedirPersistenciaDaMidia(admin, { organizationId, conversationId, messageId });
  }

  // Eco do próprio envio não carimba a conversa como mensagem recebida do cliente.
  if (!msg.fromMe) {
    await marcarConversaComMensagem(admin, {
      organizationId,
      conversationId,
      direction: "inbound",
      preview: (msg.texto ?? (temMidia ? "[mídia]" : "")).slice(0, 200),
      at: msg.timestamp,
      canal: CANAL_FZAP,
    });
    await aplicarEfeitosPosEntrada(admin, {
      organizationId,
      contactId,
      conversationId,
      messageId,
      channelSessionId,
      texto: msg.texto ?? msg.legenda ?? null,
      nomeDoContato: null,
      origem: "fzap_webhook",
      canal: CANAL_FZAP,
    });
  }

  return { status: "ingested", conversationId, messageId };
}

export async function aplicarReciboFzap(
  admin: SupabaseClient,
  input: { organizationId: string; channelSessionId: string; evento: Record<string, unknown>; lido: boolean },
): Promise<ResultadoFzap> {
  const id = str(input.evento.ID) ?? str(input.evento.id);
  if (!id) return { status: "ignored", reason: "recibo_sem_id" };
  const agora = new Date().toISOString();
  const tipo = str(input.evento.ReceiptType) ?? str(input.evento.type) ?? str(input.evento.Type);
  const lido = input.lido || tipo === "read" || tipo === "read-self";
  const entregue = lido || tipo === "delivered" || tipo === "delivery";
  if (!lido && !entregue) {
    return { status: "ignored", reason: tipo ? "recibo_tipo_desconhecido" : "recibo_sem_tipo" };
  }

  if (lido) {
    // Leitura: cada carimbo tem a sua guarda de "uma vez só". `read_at` entra
    // primeiro; `delivered_at` é carimbado depois, só se ainda estiver vazio,
    // para uma leitura nunca reescrever a hora em que a mensagem tocou o
    // aparelho (mesma regra de `meta/status-update.ts`).
    const { data, error } = await admin
      .from("messages")
      .update({ status: "sent", updated_at: agora, read_at: agora })
      .eq("organization_id", input.organizationId)
      .eq("channel_session_id", input.channelSessionId)
      .eq("external_id", id)
      .eq("direction", "outbound")
      .is("read_at", null)
      .select("id");
    if (error) throw new Error(`fzap_receipt_update_failed: ${error.message}`);
    if ((data ?? []).length === 0) {
      return { status: "ignored", reason: "recibo_repetido_ou_desconhecido" };
    }
    const { error: erroEntrega } = await admin
      .from("messages")
      .update({ delivered_at: agora })
      .eq("organization_id", input.organizationId)
      .eq("channel_session_id", input.channelSessionId)
      .eq("external_id", id)
      .eq("direction", "outbound")
      .is("delivered_at", null);
    if (erroEntrega) {
      // Best-effort: a leitura já foi carimbada; repetir o webhook não
      // corrigiria o carimbo de entrega, e a mensagem já está visível.
      logger.warn("[fzap] delivered_at do recibo de leitura não gravado", {
        organization_id: input.organizationId,
        external_id: id,
        detail: erroEntrega.message,
      });
    }
    return { status: "ingested" };
  }

  const { data, error } = await admin
    .from("messages")
    .update({ status: "sent", updated_at: agora, delivered_at: agora })
    .eq("organization_id", input.organizationId)
    .eq("channel_session_id", input.channelSessionId)
    .eq("external_id", id)
    .eq("direction", "outbound")
    .is("delivered_at", null)
    .select("id");
  if (error) throw new Error(`fzap_receipt_update_failed: ${error.message}`);
  return (data ?? []).length > 0
    ? { status: "ingested" }
    : { status: "ignored", reason: "recibo_repetido_ou_desconhecido" };
}

export async function aplicarEstadoFzap(
  admin: SupabaseClient,
  input: { organizationId: string; channelSessionId: string; conectado: boolean; evento: Record<string, unknown> },
): Promise<ResultadoFzap> {
  const patch = input.conectado
    ? { status: "STARTING", status_reason: null, updated_at: new Date().toISOString() }
    : { status: "STOPPED", status_reason: "fzap_desconectado", updated_at: new Date().toISOString() };
  const { error } = await admin
    .from("channel_sessions")
    .update(patch)
    .eq("organization_id", input.organizationId)
    .eq("id", input.channelSessionId);
  if (error) throw new Error(`fzap_state_update_failed: ${error.message}`);
  return { status: "ingested" };
}

export async function ingerirEnvelopeFzap(
  admin: SupabaseClient,
  input: { organizationId: string; channelSessionId: string; envelope: FzapEnvelope },
): Promise<ResultadoFzap> {
  const { envelope } = input;
  if (envelope.tipo === "Message") {
    const msg = extrairMensagemFzap(envelope.evento, envelope.extras);
    if (!msg) return { status: "ignored", reason: "mensagem_fora_do_contrato" };
    return ingerirMensagemFzap(admin, {
      organizationId: input.organizationId,
      channelSessionId: input.channelSessionId,
      msg,
    });
  }
  if (envelope.tipo === "Receipt" || envelope.tipo === "ReadReceipt") {
    return aplicarReciboFzap(admin, {
      organizationId: input.organizationId,
      channelSessionId: input.channelSessionId,
      evento: envelope.evento,
      lido: envelope.tipo === "ReadReceipt",
    });
  }
  if (envelope.tipo === "Connected" || envelope.tipo === "Disconnected") {
    return aplicarEstadoFzap(admin, {
      organizationId: input.organizationId,
      channelSessionId: input.channelSessionId,
      conectado: envelope.tipo === "Connected",
      evento: envelope.evento,
    });
  }
  return {
    status: "ignored",
    reason: envelope.tipo === "MediaRetry" ? "media_retry_observado" : "evento_desconhecido",
  };
}
