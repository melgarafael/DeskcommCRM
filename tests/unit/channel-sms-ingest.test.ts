import { beforeEach, describe, expect, it, vi } from "vitest";

const encontrarContatoPorTelefone = vi.fn();
const marcarConversaComMensagem = vi.fn();
const aplicarEfeitosPosEntrada = vi.fn();
vi.mock("@/lib/channels/contato-por-telefone", () => ({
  encontrarContatoPorTelefone: (...a: unknown[]) => encontrarContatoPorTelefone(...a),
}));
vi.mock("@/lib/channels/marcar-conversa", () => ({
  marcarConversaComMensagem: (...a: unknown[]) => marcarConversaComMensagem(...a),
}));
vi.mock("@/lib/channels/pos-entrada", () => ({
  aplicarEfeitosPosEntrada: (...a: unknown[]) => aplicarEfeitosPosEntrada(...a),
}));

import { ingerirSmsRecebido } from "@/lib/channels/sms/ingest";

const SMS = {
  externalId: "SM" + "b".repeat(32),
  contaId: "AC" + "0".repeat(32),
  de: "+14155550100",
  para: "+14155550199",
  texto: "STOP",
  quantidadeDeMidias: 0,
  midias: [] as Array<{ mensagemId: string; midiaId: string; mime: string | null }>,
};

/** Admin falso que registra o que foi gravado em cada tabela. */
function adminFalso(opcoes: { erroDaMensagem?: { code: string; message: string } } = {}) {
  const gravado = { contacts: [] as unknown[], messages: [] as unknown[], conversations: [] as unknown[] };
  type Tabela = keyof typeof gravado;
  const rpc = vi.fn(async () => ({ data: "conv-1", error: null }));
  const from = vi.fn((tabela: string) => {
    const cadeia = {
      insert: (linha: unknown) => {
        gravado[tabela as Tabela].push(linha);
        return cadeia;
      },
      update: (linha: unknown) => {
        gravado[tabela as Tabela].push({ update: linha });
        return cadeia;
      },
      select: () => cadeia,
      eq: () => cadeia,
      single: async () => ({ data: { id: "contato-novo" }, error: null }),
      maybeSingle: async () =>
        tabela === "messages" && opcoes.erroDaMensagem
          ? { data: null, error: opcoes.erroDaMensagem }
          : { data: { id: "msg-1" }, error: null },
      then: (resolver: (v: unknown) => void) => resolver({ error: null }),
    };
    return cadeia;
  });
  return { admin: { from, rpc } as never, gravado, rpc };
}

const ENTRADA = { organizationId: "org-1", channelSessionId: "sess-1", sms: SMS };

describe("ingestão do SMS", () => {
  beforeEach(() => {
    encontrarContatoPorTelefone.mockReset();
    marcarConversaComMensagem.mockReset();
    aplicarEfeitosPosEntrada.mockReset();
  });

  it("contato novo nasce com origem sms e SEM afirmar que tem WhatsApp", async () => {
    encontrarContatoPorTelefone.mockResolvedValue(null);
    const { admin, gravado } = adminFalso();
    const r = await ingerirSmsRecebido(admin, ENTRADA);
    expect(r).toEqual({ status: "ingested", conversationId: "conv-1", messageId: "msg-1" });
    const contato = gravado.contacts[0] as Record<string, unknown>;
    expect(contato).toMatchObject({ organization_id: "org-1", phone_number: "+14155550100", source: "sms" });
    expect(contato).not.toHaveProperty("phone_whatsapp");
  });

  it("contato que já existe pelo telefone é reaproveitado, sem criar outro", async () => {
    encontrarContatoPorTelefone.mockResolvedValue({ id: "contato-do-whatsapp", phone_number: "+14155550100" });
    const { admin, gravado } = adminFalso();
    await ingerirSmsRecebido(admin, ENTRADA);
    expect(gravado.contacts).toHaveLength(0);
    expect((gravado.messages[0] as Record<string, unknown>).contact_id).toBe("contato-do-whatsapp");
  });

  it("a conversa é carimbada sms, e a mensagem entra com o id do fornecedor", async () => {
    encontrarContatoPorTelefone.mockResolvedValue({ id: "c1", phone_number: "+14155550100" });
    const { admin, gravado, rpc } = adminFalso();
    await ingerirSmsRecebido(admin, ENTRADA);
    expect(rpc).toHaveBeenCalledWith("fn_upsert_wa_conversation", { p_org: "org-1", p_contact: "c1", p_session: "sess-1" });
    expect(gravado.conversations).toContainEqual({ update: { channel: "sms" } });
    expect(gravado.messages[0]).toMatchObject({
      external_id: SMS.externalId,
      direction: "inbound",
      type: "text",
      body: "STOP",
      channel_session_id: "sess-1",
    });
  });

  it("o texto segue para o funil comum (STOP, negócio, agente) marcado como sms", async () => {
    encontrarContatoPorTelefone.mockResolvedValue({ id: "c1", phone_number: "+14155550100" });
    const { admin } = adminFalso();
    await ingerirSmsRecebido(admin, ENTRADA);
    expect(aplicarEfeitosPosEntrada).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ texto: "STOP", canal: "sms", origem: "sms_webhook", messageId: "msg-1" }),
    );
    expect(marcarConversaComMensagem).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ canal: "sms" }));
  });

  it("o mesmo SMS entregue de novo é duplicata, sem efeitos em dobro", async () => {
    encontrarContatoPorTelefone.mockResolvedValue({ id: "c1", phone_number: "+14155550100" });
    const { admin } = adminFalso({ erroDaMensagem: { code: "23505", message: "duplicate" } });
    const r = await ingerirSmsRecebido(admin, ENTRADA);
    expect(r).toEqual({ status: "duplicate", conversationId: "conv-1" });
    expect(aplicarEfeitosPosEntrada).not.toHaveBeenCalled();
  });

  describe("MMS: a foto que chega", () => {
    const MM = "MM" + "c".repeat(32);
    const FOTO_1 = { mensagemId: MM, midiaId: "ME" + "1".repeat(32), mime: "image/jpeg" };
    const FOTO_2 = { mensagemId: MM, midiaId: "ME" + "2".repeat(32), mime: "image/png" };
    const MMS = { ...SMS, externalId: MM, texto: "Water damage on the ceiling", quantidadeDeMidias: 2, midias: [FOTO_1, FOTO_2] };

    it("cada foto vira uma linha com a referência (não a URL), e a primeira leva o texto como legenda", async () => {
      encontrarContatoPorTelefone.mockResolvedValue({ id: "c1", phone_number: "+14155550100" });
      const { admin, gravado } = adminFalso();
      const r = await ingerirSmsRecebido(admin, { ...ENTRADA, sms: MMS });
      expect(r).toEqual({ status: "ingested", conversationId: "conv-1", messageId: "msg-1" });
      expect(gravado.messages[0]).toMatchObject({
        external_id: MM,
        type: "image",
        body: "Water damage on the ceiling",
        media_url: `sms-media:${MM}/${FOTO_1.midiaId}`,
        media_mime: "image/jpeg",
        metadata: {},
      });
      expect(gravado.messages[1]).toMatchObject({
        external_id: `${MM}#2`,
        type: "image",
        body: null,
        media_url: `sms-media:${MM}/${FOTO_2.midiaId}`,
        media_mime: "image/png",
      });
      expect(JSON.stringify(gravado.messages)).not.toContain("https://");
    });

    it("pede o download de cada foto ao worker de mídia, e o funil comum roda uma vez só", async () => {
      encontrarContatoPorTelefone.mockResolvedValue({ id: "c1", phone_number: "+14155550100" });
      const { admin, rpc } = adminFalso();
      await ingerirSmsRecebido(admin, { ...ENTRADA, sms: MMS });
      const pedidos = (rpc.mock.calls as unknown as Array<[string, Record<string, unknown>]>).filter(([nome]) => nome === "emit_event");
      expect(pedidos).toHaveLength(2);
      expect(pedidos[0]?.[1]).toMatchObject({ p_event_type: "media.persist_requested", p_entity_kind: "message", p_organization_id: "org-1" });
      expect(aplicarEfeitosPosEntrada).toHaveBeenCalledTimes(1);
      expect(aplicarEfeitosPosEntrada).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ texto: "Water damage on the ceiling", messageId: "msg-1" }));
    });

    it("mídia anunciada que não passou na conferência fica contada, sem linha", async () => {
      encontrarContatoPorTelefone.mockResolvedValue({ id: "c1", phone_number: "+14155550100" });
      const { admin, gravado } = adminFalso();
      await ingerirSmsRecebido(admin, { ...ENTRADA, sms: { ...MMS, texto: "", quantidadeDeMidias: 3, midias: [FOTO_1] } });
      expect(gravado.messages).toHaveLength(1);
      expect(gravado.messages[0]).toMatchObject({ type: "image", body: null, metadata: { sms_midias_nao_lidas: 2 } });
    });

    it("SMS só de texto continua igual: sem mídia e sem pedido de download", async () => {
      encontrarContatoPorTelefone.mockResolvedValue({ id: "c1", phone_number: "+14155550100" });
      const { admin, gravado, rpc } = adminFalso();
      await ingerirSmsRecebido(admin, ENTRADA);
      expect(gravado.messages[0]).not.toHaveProperty("media_url");
      expect((rpc.mock.calls as unknown as Array<[string]>).some(([nome]) => nome === "emit_event")).toBe(false);
    });
  });
});
