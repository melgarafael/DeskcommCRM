/**
 * Ingestão do provedor hospedado de QR (#4917, fatia F1): mensagem de texto
 * recebida vira contato, conversa e mensagem no MESMO funil dos outros canais.
 *
 * É WhatsApp de verdade — o contato carrega a identidade canônica do WhatsApp
 * (`fn_upsert_wa_contact`, `phone_whatsapp = 'sim'`) e a conversa nasce com
 * `channel = 'whatsapp'`, pelo mesmo `fn_upsert_wa_conversation`. Assim uma
 * conversa que já existia no CRM (inclusive de um número local) continua a
 * mesma; a migração F4 da issue só precisa trocar a sessão que a alimenta.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { marcarConversaComMensagem } from "../marcar-conversa";
import { canonicalPhoneBR } from "../phone-variants";
import { aplicarEfeitosPosEntrada } from "../pos-entrada";
import type { UazapiMensagemRecebida } from "./webhook";

export const CANAL_UAZAPI_CONVERSA = "whatsapp";

export type UazapiIngestResult =
  | { status: "ingested"; conversationId: string; messageId: string }
  | { status: "duplicate"; conversationId: string };

export async function ingerirMensagemUazapi(
  admin: SupabaseClient,
  input: { organizationId: string; channelSessionId: string; mensagem: UazapiMensagemRecebida },
): Promise<UazapiIngestResult> {
  const { organizationId, channelSessionId, mensagem } = input;
  const contatoId = await contatoDoTelefone(admin, organizationId, mensagem.telefone, mensagem.nome);
  const conversaId = await conversaDoWhatsapp(admin, {
    organizationId,
    contactId: contatoId,
    channelSessionId,
  });

  const agora = new Date().toISOString();
  const sentAt = mensagem.sentAt ?? agora;
  const { data, error } = await admin
    .from("messages")
    .insert({
      organization_id: organizationId,
      conversation_id: conversaId,
      contact_id: contatoId,
      channel_session_id: channelSessionId,
      external_id: mensagem.externalId,
      direction: "inbound",
      status: "delivered",
      type: "text",
      body: mensagem.texto,
      metadata: { origem: "uazapi_webhook" },
      sent_at: sentAt,
    })
    .select("id")
    .maybeSingle();

  // Reentrega do mesmo evento: `unique (organization_id, external_id)`.
  if (error?.code === "23505") return { status: "duplicate", conversationId: conversaId };
  if (error || !data) throw new Error(`uazapi_ingest_insert_failed: ${error?.message ?? "sem id"}`);
  const messageId = (data as { id: string }).id;

  await marcarConversaComMensagem(admin, {
    organizationId,
    conversationId: conversaId,
    direction: "inbound",
    preview: mensagem.texto.slice(0, 200),
    at: sentAt,
    canal: CANAL_UAZAPI_CONVERSA,
  });

  await aplicarEfeitosPosEntrada(admin, {
    organizationId,
    contactId: contatoId,
    conversationId: conversaId,
    messageId,
    channelSessionId,
    texto: mensagem.texto,
    nomeDoContato: mensagem.nome,
    origem: "uazapi_webhook",
    canal: CANAL_UAZAPI_CONVERSA,
  });

  return { status: "ingested", conversationId: conversaId, messageId };
}

async function contatoDoTelefone(
  admin: SupabaseClient,
  organizationId: string,
  telefone: string,
  nome: string | null,
): Promise<string> {
  const phone = canonicalPhoneBR(telefone);
  const { data, error } = await admin.rpc("fn_upsert_wa_contact" as never, {
    p_org: organizationId,
    p_kind: "phone",
    p_phone: phone,
    p_lid: null,
    p_chat_id: `${telefone.replace(/\D/g, "")}@c.us`,
    p_notify: nome,
  } as never);
  if (error || !data) {
    throw new Error(`uazapi_contact_upsert_failed: ${error?.code ?? "sem id"}`);
  }
  return data as string;
}

async function conversaDoWhatsapp(
  admin: SupabaseClient,
  input: { organizationId: string; contactId: string; channelSessionId: string },
): Promise<string> {
  const { data, error } = await admin.rpc("fn_upsert_wa_conversation" as never, {
    p_org: input.organizationId,
    p_contact: input.contactId,
    p_session: input.channelSessionId,
  } as never);
  if (error || !data) throw new Error("uazapi_conversation_upsert_failed");
  return data as string;
}
