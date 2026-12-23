import { beforeEach, describe, expect, it, vi } from "vitest";

import { lerEntregaFzap, type FzapEnvelope } from "@/lib/channels/fzap/webhook";

const encontrarContatoPorTelefone = vi.fn();
const marcarConversaComMensagem = vi.fn();
const aplicarEfeitosPosEntrada = vi.fn();
const gravarReacaoDeMensagem = vi.fn();

vi.mock("@/lib/channels/contato-por-telefone", () => ({
  encontrarContatoPorTelefone: (...a: unknown[]) => encontrarContatoPorTelefone(...a),
}));
vi.mock("@/lib/channels/marcar-conversa", () => ({
  marcarConversaComMensagem: (...a: unknown[]) => marcarConversaComMensagem(...a),
}));
vi.mock("@/lib/channels/pos-entrada", () => ({
  aplicarEfeitosPosEntrada: (...a: unknown[]) => aplicarEfeitosPosEntrada(...a),
}));
vi.mock("@/lib/channels/reacao", () => ({
  gravarReacaoDeMensagem: (...a: unknown[]) => gravarReacaoDeMensagem(...a),
}));

import { ingerirEnvelopeFzap, telefoneDoJid, extrairMensagemFzap } from "@/lib/channels/fzap/inbound";
import {
  acceptsInboundWebhook,
  handleInboundWebhook,
  verifyInboundWebhookSignature,
} from "@/lib/channels/inbound";

describe("parser de payload FZAP para a ingestão", () => {
  it("extrai telefone de JID de usuário e ignora grupo/newsletter", () => {
    expect(telefoneDoJid("5511999998888@s.whatsapp.net")).toBe("+5511999998888");
    expect(telefoneDoJid("5511999998888:12@s.whatsapp.net")).toBe("+5511999998888");
    expect(telefoneDoJid("123@g.us")).toBeNull();
    expect(telefoneDoJid("123@newsletter")).toBeNull();
    expect(telefoneDoJid(null)).toBeNull();
  });

  it("extrai texto de Message com Info/Message PascalCase e camelCase", () => {
    const a = extrairMensagemFzap(
      {
        Info: { ID: "M1", Chat: "5511999@s.whatsapp.net", Sender: "5511999@s.whatsapp.net", IsFromMe: false, Timestamp: 1735000000 },
        Message: { conversation: "olá" },
      },
      {},
    );
    expect(a).toMatchObject({ id: "M1", texto: "olá", tipo: "text", fromMe: false, timestamp: "2024-12-24T00:26:40.000Z" });

    const b = extrairMensagemFzap(
      {
        info: { id: "M2", chat: "5511999@s.whatsapp.net", sender: "5511999@s.whatsapp.net", fromMe: false },
        message: { extendedTextMessage: { text: "oi camel" } },
      },
      {},
    );
    expect(b).toMatchObject({ id: "M2", texto: "oi camel", tipo: "text" });
  });

  it("extrai imagem/áudio/documento/vídeo com legenda, mime, nome e mídia por base64 ou URL dos extras", () => {
    const img = extrairMensagemFzap(
      {
        Info: { ID: "M3", Chat: "5511999@s.whatsapp.net", IsFromMe: false },
        Message: { imageMessage: { caption: "foto", mimetype: "image/jpeg", fileName: "a.jpg" } },
      },
      { base64: "QUJD", mimeType: "image/jpeg" },
    );
    expect(img).toMatchObject({ tipo: "image", legenda: "foto", mime: "image/jpeg", fileName: "a.jpg", base64: "QUJD" });

    const audio = extrairMensagemFzap(
      {
        Info: { ID: "M4", Chat: "5511999@s.whatsapp.net", IsFromMe: false },
        Message: { audioMessage: { mimetype: "audio/ogg; codecs=opus", ptt: true } },
      },
      { downloadURL: "https://media.exemplo/audio.ogg" },
    );
    expect(audio).toMatchObject({ tipo: "audio", url: "https://media.exemplo/audio.ogg" });

    const doc = extrairMensagemFzap(
      {
        Info: { ID: "M5", Chat: "5511999@s.whatsapp.net", IsFromMe: false },
        Message: { documentMessage: { fileName: "contrato.pdf", mimetype: "application/pdf", caption: "segue" } },
      },
      {},
    );
    expect(doc).toMatchObject({ tipo: "document", fileName: "contrato.pdf", legenda: "segue" });

    const video = extrairMensagemFzap(
      {
        Info: { ID: "M6", Chat: "5511999@s.whatsapp.net", IsFromMe: false },
        Message: { videoMessage: { mimetype: "video/mp4", caption: "clipe" } },
      },
      {},
    );
    expect(video).toMatchObject({ tipo: "video", legenda: "clipe" });
  });

  it("não transforma grupo nem reação em mensagem comum", () => {
    expect(
      extrairMensagemFzap(
        { Info: { ID: "M7", Chat: "123@g.us", IsFromMe: false }, Message: { conversation: "oi" } },
        {},
      ),
    ).toBeNull();
    const reac = extrairMensagemFzap(
      {
        Info: { ID: "M8", Chat: "5511999@s.whatsapp.net", IsFromMe: false },
        Message: { reactionMessage: { key: { ID: "M1" }, text: "👍" } },
      },
      {},
    );
    expect(reac).toMatchObject({ tipo: "reaction", texto: "👍", id: "M8" });
  });
});

interface LinhaOutbound {
  id: string;
  organization_id: string;
  channel_session_id: string;
  external_id: string;
  direction: string;
  status: string;
  delivered_at: string | null;
  read_at: string | null;
}

/** Admin falso que registra o que foi gravado em cada tabela. */
function adminFalso(
  opcoes: {
    erroDaMensagem?: { code: string; message: string };
    mensagensOutbound?: LinhaOutbound[];
  } = {},
) {
  const gravado = {
    contacts: [] as Array<Record<string, unknown>>,
    messages: [] as Array<Record<string, unknown>>,
    channel_sessions: [] as Array<Record<string, unknown>>,
  };
  const outbound = new Map((opcoes.mensagensOutbound ?? []).map((m) => [m.external_id, { ...m }]));
  const rpc = vi.fn(async (nome: string) => {
    if (nome === "fn_upsert_wa_conversation") return { data: "conv-1", error: null };
    return { data: null, error: null };
  });

  const from = vi.fn((tabela: "contacts" | "messages" | "channel_sessions") => {
    let modo: "select" | "insert" | "update" = "select";
    let patch: Record<string, unknown> | null = null;
    const filtros: Array<(linha: Record<string, unknown>) => boolean> = [];

    const cadeia: Record<string, unknown> = {
      insert(linha: Record<string, unknown>) {
        modo = "insert";
        if (tabela === "contacts" || tabela === "messages") gravado[tabela].push(linha);
        return cadeia;
      },
      update(p: Record<string, unknown>) {
        modo = "update";
        patch = p;
        gravado[tabela].push({ update: p });
        return cadeia;
      },
      select() {
        return cadeia;
      },
      eq(col: string, val: unknown) {
        if (modo === "update") filtros.push((linha) => linha[col] === val);
        return cadeia;
      },
      is(col: string, val: unknown) {
        if (modo === "update") filtros.push((linha) => (linha[col] ?? null) === val);
        return cadeia;
      },
      in() {
        return cadeia;
      },
      limit() {
        return cadeia;
      },
      single: async () => {
        if (modo === "insert" && tabela === "contacts") return { data: { id: "contato-novo" }, error: null };
        return { data: null, error: null };
      },
      maybeSingle: async () => {
        if (modo === "insert" && tabela === "messages") {
          if (opcoes.erroDaMensagem) return { data: null, error: opcoes.erroDaMensagem };
          return { data: { id: "msg-1" }, error: null };
        }
        return { data: null, error: null };
      },
      then(resolver: (v: unknown) => void) {
        if (modo === "update" && tabela === "messages" && patch) {
          let afetadas = 0;
          for (const linha of outbound.values()) {
            if (filtros.every((filtro) => filtro(linha as unknown as Record<string, unknown>))) {
              Object.assign(linha, patch);
              afetadas += 1;
            }
          }
          resolver({ data: afetadas > 0 ? [{ id: "msg-out" }] : [], error: null });
          return;
        }
        resolver({ data: null, error: null });
      },
    };
    return cadeia;
  });

  return { admin: { from, rpc } as never, gravado, rpc, outbound };
}

function envelope(
  tipo: FzapEnvelope["tipo"],
  evento: Record<string, unknown>,
  extras: Record<string, unknown> = {},
): FzapEnvelope {
  return { tipo, evento, extras, token: null, instanceName: null, raw: {} };
}

const ORG = "org-1";
const SESSAO = "sess-1";
const TELEFONE = "5511999998888";
const JID = `${TELEFONE}@s.whatsapp.net`;

const ENTRADA = { organizationId: ORG, channelSessionId: SESSAO };

describe("ingestão FZAP", () => {
  beforeEach(() => {
    encontrarContatoPorTelefone.mockReset();
    marcarConversaComMensagem.mockReset();
    aplicarEfeitosPosEntrada.mockReset();
    gravarReacaoDeMensagem.mockReset();
    encontrarContatoPorTelefone.mockResolvedValue(null);
  });

  it("mensagem de texto vira contato, conversa e mensagem, e chama o pós-entrada", async () => {
    const { admin, gravado, rpc } = adminFalso();
    const r = await ingerirEnvelopeFzap(admin, {
      ...ENTRADA,
      envelope: envelope("Message", {
        Info: { ID: "M1", Chat: JID, Sender: JID, IsFromMe: false, Timestamp: 1735000000 },
        Message: { conversation: "olá" },
      }),
    });
    expect(r).toEqual({ status: "ingested", conversationId: "conv-1", messageId: "msg-1" });
    expect(gravado.contacts[0]).toMatchObject({
      organization_id: ORG,
      phone_number: `+${TELEFONE}`,
      source: "whatsapp",
    });
    expect(rpc).toHaveBeenCalledWith("fn_upsert_wa_conversation", {
      p_org: ORG,
      p_contact: "contato-novo",
      p_session: SESSAO,
    });
    expect(gravado.messages[0]).toMatchObject({
      organization_id: ORG,
      conversation_id: "conv-1",
      contact_id: "contato-novo",
      channel_session_id: SESSAO,
      external_id: "M1",
      direction: "inbound",
      status: "delivered",
      sent_at: "2024-12-24T00:26:40.000Z",
      type: "text",
      body: "olá",
    });
    expect(marcarConversaComMensagem).toHaveBeenCalledWith(
      admin,
      expect.objectContaining({
        organizationId: ORG,
        conversationId: "conv-1",
        direction: "inbound",
        preview: "olá",
        at: "2024-12-24T00:26:40.000Z",
        canal: "whatsapp",
      }),
    );
    expect(aplicarEfeitosPosEntrada).toHaveBeenCalledWith(
      admin,
      expect.objectContaining({
        organizationId: ORG,
        contactId: "contato-novo",
        conversationId: "conv-1",
        messageId: "msg-1",
        channelSessionId: SESSAO,
        texto: "olá",
        origem: "fzap_webhook",
        canal: "whatsapp",
      }),
    );
  });

  it("contato que já existe pelo telefone é reaproveitado, sem criar outro", async () => {
    encontrarContatoPorTelefone.mockResolvedValue({ id: "c1", phone_number: `+${TELEFONE}` });
    const { admin, gravado } = adminFalso();
    const r = await ingerirEnvelopeFzap(admin, {
      ...ENTRADA,
      envelope: envelope("Message", {
        Info: { ID: "M2", Chat: JID, IsFromMe: false },
        Message: { conversation: "oi" },
      }),
    });
    expect(r).toEqual({ status: "ingested", conversationId: "conv-1", messageId: "msg-1" });
    expect(gravado.contacts).toHaveLength(0);
    expect(gravado.messages[0]).toMatchObject({ contact_id: "c1" });
  });

  it("reentrega com 23505 devolve duplicate, sem efeitos em dobro", async () => {
    encontrarContatoPorTelefone.mockResolvedValue({ id: "c1", phone_number: `+${TELEFONE}` });
    const { admin } = adminFalso({ erroDaMensagem: { code: "23505", message: "duplicate" } });
    const r = await ingerirEnvelopeFzap(admin, {
      ...ENTRADA,
      envelope: envelope("Message", {
        Info: { ID: "M1", Chat: JID, IsFromMe: false },
        Message: { conversation: "olá" },
      }),
    });
    expect(r).toEqual({ status: "duplicate", conversationId: "conv-1" });
    expect(marcarConversaComMensagem).not.toHaveBeenCalled();
    expect(aplicarEfeitosPosEntrada).not.toHaveBeenCalled();
  });

  it("fromMe vira eco outbound e não carimba a conversa como entrada", async () => {
    const { admin, gravado } = adminFalso();
    const r = await ingerirEnvelopeFzap(admin, {
      ...ENTRADA,
      envelope: envelope("Message", {
        Info: { ID: "M9", Chat: JID, Sender: "5511888887777@s.whatsapp.net", IsFromMe: true },
        Message: { conversation: "resposta enviada pelo celular" },
      }),
    });
    expect(r).toEqual({ status: "ingested", conversationId: "conv-1", messageId: "msg-1" });
    expect(gravado.messages[0]).toMatchObject({
      external_id: "M9",
      direction: "outbound",
      status: "sent",
      body: "resposta enviada pelo celular",
    });
    expect(marcarConversaComMensagem).not.toHaveBeenCalled();
    expect(aplicarEfeitosPosEntrada).not.toHaveBeenCalled();
  });

  it("mídia por URL pede persistência ao worker e guarda a legenda como corpo", async () => {
    encontrarContatoPorTelefone.mockResolvedValue({ id: "c1", phone_number: `+${TELEFONE}` });
    const { admin, gravado, rpc } = adminFalso();
    const r = await ingerirEnvelopeFzap(admin, {
      ...ENTRADA,
      envelope: envelope(
        "Message",
        {
          Info: { ID: "M3", Chat: JID, IsFromMe: false },
          Message: { imageMessage: { caption: "foto", mimetype: "image/jpeg", fileName: "a.jpg" } },
        },
        { downloadURL: "https://media.exemplo/a.jpg" },
      ),
    });
    expect(r).toEqual({ status: "ingested", conversationId: "conv-1", messageId: "msg-1" });
    expect(gravado.messages[0]).toMatchObject({
      type: "image",
      body: "foto",
      media_url: "fzap-media:M3",
      media_mime: "image/jpeg",
      metadata: { file_name: "a.jpg", fzap_media_url: "https://media.exemplo/a.jpg" },
    });
    expect(rpc).toHaveBeenCalledWith(
      "emit_event",
      expect.objectContaining({
        p_event_type: "media.persist_requested",
        p_entity_kind: "message",
        p_entity_id: "msg-1",
        p_organization_id: ORG,
      }),
    );
  });

  it("Receipt/ReadReceipt atualiza delivered_at/read_at uma vez", async () => {
    const base = {
      id: "msg-out-1",
      organization_id: ORG,
      channel_session_id: SESSAO,
      direction: "outbound",
      status: "sent",
      delivered_at: null,
      read_at: null,
    };
    const { admin, gravado, outbound } = adminFalso({
      mensagensOutbound: [
        { ...base, external_id: "M1" },
        { ...base, id: "msg-out-2", external_id: "M2" },
      ],
    });

    const entregue1 = await ingerirEnvelopeFzap(admin, {
      ...ENTRADA,
      envelope: envelope("Receipt", { ID: "M1", ReceiptType: "delivered" }),
    });
    expect(entregue1).toEqual({ status: "ingested" });
    expect(gravado.messages[0]).toMatchObject({
      update: { status: "sent", delivered_at: expect.any(String) },
    });
    const entregue2 = await ingerirEnvelopeFzap(admin, {
      ...ENTRADA,
      envelope: envelope("Receipt", { ID: "M1", ReceiptType: "delivered" }),
    });
    expect(entregue2).toEqual({ status: "ignored", reason: "recibo_repetido_ou_desconhecido" });
    expect(outbound.get("M1")?.read_at).toBeNull();

    const lido1 = await ingerirEnvelopeFzap(admin, {
      ...ENTRADA,
      envelope: envelope("ReadReceipt", { ID: "M2" }),
    });
    expect(lido1).toEqual({ status: "ingested" });
    expect(gravado.messages).toContainEqual({
      update: { status: "sent", updated_at: expect.any(String), read_at: expect.any(String) },
    });
    expect(outbound.get("M2")).toMatchObject({
      delivered_at: expect.any(String),
      read_at: expect.any(String),
    });
    const lido2 = await ingerirEnvelopeFzap(admin, {
      ...ENTRADA,
      envelope: envelope("ReadReceipt", { ID: "M2" }),
    });
    expect(lido2).toEqual({ status: "ignored", reason: "recibo_repetido_ou_desconhecido" });
  });

  it("ReadReceipt depois de delivered preserva o delivered_at original e não move read_at em repetição", async () => {
    const entregaOriginal = "2026-01-01T10:00:00.000Z";
    const { admin, outbound } = adminFalso({
      mensagensOutbound: [
        {
          id: "msg-out-3",
          organization_id: ORG,
          channel_session_id: SESSAO,
          external_id: "M3",
          direction: "outbound",
          status: "sent",
          delivered_at: entregaOriginal,
          read_at: null,
        },
      ],
    });

    const lido = await ingerirEnvelopeFzap(admin, {
      ...ENTRADA,
      envelope: envelope("ReadReceipt", { ID: "M3" }),
    });
    expect(lido).toEqual({ status: "ingested" });
    const linha = outbound.get("M3");
    expect(linha?.delivered_at).toBe(entregaOriginal);
    expect(linha?.read_at).toEqual(expect.any(String));
    const leituraOriginal = linha?.read_at;

    const lidoDeNovo = await ingerirEnvelopeFzap(admin, {
      ...ENTRADA,
      envelope: envelope("ReadReceipt", { ID: "M3" }),
    });
    expect(lidoDeNovo).toEqual({ status: "ignored", reason: "recibo_repetido_ou_desconhecido" });
    expect(outbound.get("M3")?.read_at).toBe(leituraOriginal);

    // Out-of-order: um Receipt atrasado depois da leitura não mexe em read_at.
    const entregueAtrasado = await ingerirEnvelopeFzap(admin, {
      ...ENTRADA,
      envelope: envelope("Receipt", { ID: "M3", ReceiptType: "delivered" }),
    });
    expect(entregueAtrasado).toEqual({ status: "ignored", reason: "recibo_repetido_ou_desconhecido" });
    expect(outbound.get("M3")?.read_at).toBe(leituraOriginal);
  });

  it("Receipt sem ReceiptType ou com tipo desconhecido é ignorado com motivo, sem update", async () => {
    const { admin, gravado } = adminFalso({
      mensagensOutbound: [
        {
          id: "msg-out-4",
          organization_id: ORG,
          channel_session_id: SESSAO,
          external_id: "M4",
          direction: "outbound",
          status: "sent",
          delivered_at: null,
          read_at: null,
        },
      ],
    });

    const semTipo = await ingerirEnvelopeFzap(admin, {
      ...ENTRADA,
      envelope: envelope("Receipt", { ID: "M4" }),
    });
    expect(semTipo).toEqual({ status: "ignored", reason: "recibo_sem_tipo" });

    const desconhecido = await ingerirEnvelopeFzap(admin, {
      ...ENTRADA,
      envelope: envelope("Receipt", { ID: "M4", ReceiptType: "played" }),
    });
    expect(desconhecido).toEqual({ status: "ignored", reason: "recibo_tipo_desconhecido" });
    expect(gravado.messages).toHaveLength(0);
  });

  it("reação usa gravarReacaoDeMensagem ligada ao alvo", async () => {
    gravarReacaoDeMensagem.mockResolvedValue({
      status: "gravada",
      messageId: "reac-1",
      conversationId: "conv-1",
    });
    const { admin } = adminFalso();
    const r = await ingerirEnvelopeFzap(admin, {
      ...ENTRADA,
      envelope: envelope("Message", {
        Info: { ID: "M8", Chat: JID, Sender: JID, IsFromMe: false, Timestamp: 1735000000 },
        Message: { reactionMessage: { key: { ID: "M1" }, text: "👍" } },
      }),
    });
    expect(r).toEqual({ status: "ingested", conversationId: "conv-1", messageId: "reac-1" });
    expect(gravarReacaoDeMensagem).toHaveBeenCalledWith(
      admin,
      expect.objectContaining({
        organizationId: ORG,
        channelSessionId: SESSAO,
        externalId: "M8",
        alvoExternalId: "M1",
        emoji: "👍",
        author: JID,
        direction: "inbound",
        sentAt: "2024-12-24T00:26:40.000Z",
        canal: "fzap",
      }),
    );
    expect(marcarConversaComMensagem).not.toHaveBeenCalled();
    expect(aplicarEfeitosPosEntrada).not.toHaveBeenCalled();
  });

  it("grupo é ignorado como mensagem fora do contrato", async () => {
    const { admin } = adminFalso();
    const r = await ingerirEnvelopeFzap(admin, {
      ...ENTRADA,
      envelope: envelope("Message", {
        Info: { ID: "M7", Chat: "123@g.us", IsFromMe: false },
        Message: { conversation: "oi grupo" },
      }),
    });
    expect(r).toEqual({ status: "ignored", reason: "mensagem_fora_do_contrato" });
    expect(aplicarEfeitosPosEntrada).not.toHaveBeenCalled();
  });

  it("MediaRetry é observado e ignorado", async () => {
    const { admin } = adminFalso();
    const r = await ingerirEnvelopeFzap(admin, {
      ...ENTRADA,
      envelope: envelope("MediaRetry", { ID: "M1" }),
    });
    expect(r).toEqual({ status: "ignored", reason: "media_retry_observado" });
  });
});

describe("seam de entrada FZAP", () => {
  const SEGREDO = "s".repeat(32);
  const headers = (secret?: string) => new Headers(secret ? { "x-fzap-secret": secret } : {});
  const sessao = { id: SESSAO, organization_id: ORG, provider: "fzap" };

  beforeEach(() => {
    encontrarContatoPorTelefone.mockReset();
    marcarConversaComMensagem.mockReset();
    aplicarEfeitosPosEntrada.mockReset();
    gravarReacaoDeMensagem.mockReset();
    encontrarContatoPorTelefone.mockResolvedValue({ id: "c1", phone_number: `+${TELEFONE}` });
  });

  it("a rota genérica aceita o canal e confere x-fzap-secret (token do corpo desligado)", () => {
    expect(acceptsInboundWebhook("fzap")).toBe(true);
    const rawBody = JSON.stringify({ type: "Message", token: "t".repeat(24), event: {} });
    expect(verifyInboundWebhookSignature("fzap", rawBody, headers(SEGREDO), SEGREDO)).toBe(true);
    expect(verifyInboundWebhookSignature("fzap", rawBody, headers("x".repeat(32)), SEGREDO)).toBe(false);
    expect(verifyInboundWebhookSignature("fzap", rawBody, headers(), SEGREDO)).toBe(false);
    expect(verifyInboundWebhookSignature("fzap", rawBody, headers(), null)).toBe(false);
  });

  it("assinatura ruim é unauthorized e não grava nada", async () => {
    const { admin } = adminFalso();
    const r = await handleInboundWebhook(admin, {
      session: sessao,
      rawBody: JSON.stringify({ type: "Message", event: {} }),
      headers: headers("x".repeat(32)),
      secret: SEGREDO,
    });
    expect(r).toEqual({ ok: false, code: "unauthorized", message: "bad_signature" });
    expect(encontrarContatoPorTelefone).not.toHaveBeenCalled();
    expect(aplicarEfeitosPosEntrada).not.toHaveBeenCalled();
  });

  it("Message autenticada entra pela ingestão e devolve o desfecho", async () => {
    const { admin } = adminFalso();
    const rawBody = JSON.stringify({
      type: "Message",
      event: {
        Info: { ID: "M1", Chat: JID, Sender: JID, IsFromMe: false },
        Message: { conversation: "olá" },
      },
    });
    const r = await handleInboundWebhook(admin, {
      session: sessao,
      rawBody,
      headers: headers(SEGREDO),
      secret: SEGREDO,
    });
    expect(r).toEqual({ ok: true, body: { status: "ingested", conversationId: "conv-1", messageId: "msg-1" } });
    expect(aplicarEfeitosPosEntrada).toHaveBeenCalledTimes(1);
  });

  it("Receipt, Connected e Disconnected roteiam para recibo e estado", async () => {
    const { admin, gravado } = adminFalso({
      mensagensOutbound: [
        {
          id: "msg-out-1",
          organization_id: ORG,
          channel_session_id: SESSAO,
          external_id: "M1",
          direction: "outbound",
          status: "sent",
          delivered_at: null,
          read_at: null,
        },
      ],
    });
    const recibo = await handleInboundWebhook(admin, {
      session: sessao,
      rawBody: JSON.stringify({ type: "Receipt", event: { ID: "M1", ReceiptType: "delivered" } }),
      headers: headers(SEGREDO),
      secret: SEGREDO,
    });
    expect(recibo).toEqual({ ok: true, body: { status: "ingested" } });
    expect(gravado.messages[0]).toMatchObject({ update: { delivered_at: expect.any(String) } });

    const conectado = await handleInboundWebhook(admin, {
      session: sessao,
      rawBody: JSON.stringify({ type: "Connected", event: {} }),
      headers: headers(SEGREDO),
      secret: SEGREDO,
    });
    expect(conectado).toEqual({ ok: true, body: { status: "ingested" } });
    expect(gravado.channel_sessions[0]).toMatchObject({
      update: { status: "STARTING", status_reason: null },
    });

    const desconectado = await handleInboundWebhook(admin, {
      session: sessao,
      rawBody: JSON.stringify({ type: "Disconnected", event: {} }),
      headers: headers(SEGREDO),
      secret: SEGREDO,
    });
    expect(desconectado).toEqual({ ok: true, body: { status: "ingested" } });
    expect(gravado.channel_sessions[1]).toMatchObject({
      update: { status: "STOPPED", status_reason: "fzap_desconectado" },
    });
  });

  it("evento desconhecido e MediaRetry são ignorados com motivo", async () => {
    const { admin } = adminFalso();
    const desconhecido = await handleInboundWebhook(admin, {
      session: sessao,
      rawBody: JSON.stringify({ type: "Presence", event: {} }),
      headers: headers(SEGREDO),
      secret: SEGREDO,
    });
    expect(desconhecido).toEqual({ ok: true, body: { status: "ignored", reason: "evento_desconhecido" } });
    const retry = await handleInboundWebhook(admin, {
      session: sessao,
      rawBody: JSON.stringify({ type: "MediaRetry", event: { ID: "M1" } }),
      headers: headers(SEGREDO),
      secret: SEGREDO,
    });
    expect(retry).toEqual({ ok: true, body: { status: "ignored", reason: "media_retry_observado" } });
  });

  it("JSON inválido e envelope fora do contrato são recusados com código próprio", async () => {
    const { admin } = adminFalso();
    const invalido = await handleInboundWebhook(admin, {
      session: sessao,
      rawBody: "não é json",
      headers: headers(SEGREDO),
      secret: SEGREDO,
    });
    expect(invalido).toEqual({ ok: false, code: "invalid_json", message: "invalid_json" });
    const contrato = await handleInboundWebhook(admin, {
      session: sessao,
      rawBody: JSON.stringify({ nada: true }),
      headers: headers(SEGREDO),
      secret: SEGREDO,
    });
    expect(contrato).toMatchObject({ ok: false, code: "contrato_violado" });
    expect(encontrarContatoPorTelefone).not.toHaveBeenCalled();
  });

  it("form-urlencoded é lido pelo mesmo parser do webhook", () => {
    const form = new URLSearchParams({
      type: "Receipt",
      token: "t".repeat(24),
      jsonData: JSON.stringify({ ID: "MSG1", ReceiptType: "delivered" }),
    }).toString();
    const leitura = lerEntregaFzap(
      form,
      new Headers({ "content-type": "application/x-www-form-urlencoded" }),
    );
    expect(leitura.ok).toBe(true);
    if (leitura.ok) {
      expect(leitura.envelope.tipo).toBe("Receipt");
      expect(leitura.envelope.evento.ID).toBe("MSG1");
    }
  });
});
