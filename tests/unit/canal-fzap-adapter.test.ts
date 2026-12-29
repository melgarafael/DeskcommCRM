import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/automation/outbound-ip", () => ({
  assertDestinoResolvidoSeguro: async () => [{ address: "93.184.216.34", family: 4 }],
}));
vi.mock("@/lib/automation/outbound-fetch", () => ({
  fetchNoEnderecoConferido: (u: string | URL, init: RequestInit) => fetch(u, init),
}));
const creds = vi.fn();
vi.mock("@/lib/channels/fzap/credentials", () => ({
  credenciaisDaInstanciaFzap: (...a: unknown[]) => creds(...a),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));

import { getAdapter } from "@/lib/channels";

const ENVELOPE = {
  organizationId: "org-1",
  sessionRef: "inst-1",
  to: "5511999998888",
  kind: "text" as const,
  body: "Olá",
};

function responder(status: number, corpo: unknown, headers: Record<string, string> = {}) {
  const f = vi.fn(async () => new Response(JSON.stringify(corpo), { status, headers }));
  vi.stubGlobal("fetch", f);
  return f;
}

beforeEach(() => {
  creds.mockReset();
  creds.mockResolvedValue({
    channelSessionId: "s1",
    baseUrl: "https://fzap.exemplo.com",
    token: "tok-instancia-segredo",
    instanceId: "inst-1",
    webhookSecret: "wsegredo",
    webhookId: "wh1",
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("adapter FZAP", () => {
  const adapter = getAdapter("fzap");

  it("endereça telefone normalizado e recusa grupo", () => {
    expect(
      adapter.resolveRecipient({
        isGroup: false,
        groupChatId: null,
        phoneNumber: "+55 (11) 99999-8888",
        waIdentity: null,
      }),
    ).toBe("5511999998888");
    expect(
      adapter.resolveRecipient({
        isGroup: true,
        groupChatId: "1@g.us",
        phoneNumber: "+5511999998888",
        waIdentity: null,
      }),
    ).toBeNull();
    expect(
      adapter.resolveRecipient({ isGroup: false, groupChatId: null, phoneNumber: null, waIdentity: null }),
    ).toBeNull();
  });

  it("envia texto pelo endpoint nativo com header token e devolve data.id", async () => {
    const f = responder(200, { success: true, code: 200, data: { id: "ABC123", timestamp: 1735000000 } });
    const r = await adapter.send(ENVELOPE);
    expect(r).toEqual({ externalId: "ABC123" });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(String(url)).toBe("https://fzap.exemplo.com/chat/send/text");
    expect((init.headers as Record<string, string>).token).toBe("tok-instancia-segredo");
    expect(JSON.parse(String(init.body))).toEqual({ phone: "5511999998888", body: "Olá" });
  });

  it("chama beforeSend antes de sair e escolhe endpoint/campos de imagem, áudio PTT, documento e vídeo", async () => {
    const ordem: string[] = [];
    const fBefore = responder(200, { success: true, data: { id: "M1" } });
    await adapter.send({ ...ENVELOPE, beforeSend: async () => void ordem.push("antes") });
    expect(ordem).toEqual(["antes"]);
    expect(fBefore).toHaveBeenCalledTimes(1);

    const casos: Array<[Record<string, unknown>, string, Record<string, unknown>]> = [
      [
        { kind: "image", media: { url: "https://x/a.jpg", mime: "image/jpeg", filename: "a.jpg", caption: "foto" } },
        "/chat/send/image",
        {
          phone: "5511999998888",
          image: "https://x/a.jpg",
          mimeType: "image/jpeg",
          fileName: "a.jpg",
          caption: "foto",
        },
      ],
      [
        { kind: "audio", media: { url: "https://x/a.ogg", mime: "audio/ogg" } },
        "/chat/send/audio",
        { phone: "5511999998888", audio: "https://x/a.ogg", ptt: true },
      ],
      [
        {
          kind: "document",
          media: { url: "https://x/a.pdf", mime: "application/pdf", filename: "a.pdf", caption: "doc" },
        },
        "/chat/send/document",
        {
          phone: "5511999998888",
          document: "https://x/a.pdf",
          fileName: "a.pdf",
          mimeType: "application/pdf",
          caption: "doc",
        },
      ],
      [
        { kind: "video", media: { url: "https://x/a.mp4", mime: "video/mp4", caption: "cli" } },
        "/chat/send/video",
        { phone: "5511999998888", video: "https://x/a.mp4", caption: "cli" },
      ],
    ];
    for (const [extra, path, esperado] of casos) {
      const f = responder(200, { success: true, data: { id: "M2" } });
      await adapter.send({ ...ENVELOPE, ...extra } as never);
      const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
      expect(String(url)).toContain(path);
      expect(JSON.parse(String(init.body))).toEqual(esperado);
    }
  });

  it("recusa tipos não suportados com fzap_error: tipo_nao_suportado", async () => {
    for (const kind of ["contact", "location", "sticker", "template"] as const) {
      const f = responder(200, { success: true, data: { id: "x" } });
      await expect(adapter.send({ ...ENVELOPE, kind, body: undefined } as never)).rejects.toThrow(
        /^fzap_error: tipo_nao_suportado/,
      );
      expect(f).not.toHaveBeenCalled();
    }
  });

  it("mapeia 429 → throttled, 401/403/409 → notConfigured e 422 → sendFailed, sem vazar token", async () => {
    responder(429, { success: false, error: "rate" });
    await expect(adapter.send(ENVELOPE)).rejects.toThrow(/^fzap_throttled:/);
    responder(401, { success: false, error: "no" });
    await expect(adapter.send(ENVELOPE)).rejects.toThrow(/^fzap_not_configured:/);
    responder(403, { success: false, error: "no" });
    await expect(adapter.send(ENVELOPE)).rejects.toThrow(/^fzap_not_configured:/);
    responder(409, { success: false, error: "desconectado" });
    await expect(adapter.send(ENVELOPE)).rejects.toThrow(/^fzap_not_configured:/);
    responder(422, { success: false, error: "bad phone tok-instancia-segredo" });
    const err = await adapter.send(ENVELOPE).then(
      () => new Error("x"),
      (e: Error) => e,
    );
    expect(err.message).toMatch(/^fzap_error:/);
    expect(err.message).not.toContain("tok-instancia-segredo");
    expect(err.message).not.toContain("fzap.exemplo.com");
  });

  it("sucesso sem data.id lança fzap_send_without_id", async () => {
    responder(200, { success: true, data: null });
    await expect(adapter.send(ENVELOPE)).rejects.toThrow(/^fzap_send_without_id/);
  });

  it("sem credencial responde notConfigured sem chamar a rede", async () => {
    creds.mockResolvedValue(null);
    const f = responder(200, { success: true, data: { id: "x" } });
    await expect(adapter.send(ENVELOPE)).rejects.toThrow(/^fzap_not_configured:/);
    expect(f).not.toHaveBeenCalled();
  });

  it("reação e markread usam /chat/react e /chat/markread com os ids do envelope", async () => {
    const f = responder(200, { success: true, data: null });
    await adapter.sendReaction!({
      organizationId: "org-1",
      sessionRef: "inst-1",
      recipient: "5511999998888",
      externalId: "MSG1",
      emoji: "👍",
    });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(String(url)).toContain("/chat/react");
    expect(JSON.parse(String(init.body))).toMatchObject({ phone: "5511999998888", id: "MSG1", body: "👍" });

    const fVazio = responder(200, { success: true, data: null });
    await adapter.sendReaction!({
      organizationId: "org-1",
      sessionRef: "inst-1",
      recipient: "5511999998888",
      externalId: "MSG1",
      emoji: "",
    });
    expect(JSON.parse(String((fVazio.mock.calls[0] as unknown as [string, RequestInit])[1].body))).toMatchObject({
      body: "remove",
    });

    const f2 = vi.fn(async (u: string, _i?: RequestInit) => {
      if (String(u).includes("/chat/markread")) {
        return new Response(JSON.stringify({ success: true, data: null }), { status: 200 });
      }
      return new Response(JSON.stringify({ success: true, data: { id: "MSG2" } }), { status: 200 });
    });
    vi.stubGlobal("fetch", f2);
    await adapter.send({ ...ENVELOPE, readExternalIds: ["ENTRADA1", "ENTRADA2"] } as never);
    // markread é disparado em melhor esforço (void); espera um tick para o fetch sair.
    await Promise.resolve();
    await Promise.resolve();
    const call = f2.mock.calls.find(([u]) => String(u).includes("/chat/markread")) as unknown as
      | [string, RequestInit]
      | undefined;
    expect(call).toBeTruthy();
    expect(JSON.parse(String(call![1].body))).toMatchObject({
      id: ["ENTRADA1", "ENTRADA2"],
      chat: "5511999998888@s.whatsapp.net",
    });
  });

  it("falha do markread não desfaz o envio", async () => {
    const f2 = vi.fn(async (u: string, _i?: RequestInit) => {
      if (String(u).includes("/chat/markread")) throw new Error("rede caiu");
      return new Response(JSON.stringify({ success: true, data: { id: "MSG3" } }), { status: 200 });
    });
    vi.stubGlobal("fetch", f2);
    await expect(
      adapter.send({ ...ENVELOPE, readExternalIds: ["ENTRADA1"] } as never),
    ).resolves.toEqual({ externalId: "MSG3" });
  });

  it("saúde: loggedIn true → WORKING; connected sem loggedIn → STARTING; desconectado → STOPPED; 401 → FAILED; rede → inalcançável", async () => {
    const status = (data: Record<string, unknown>, st = 200) => responder(st, { success: true, data });
    status({ connected: true, loggedIn: true });
    expect(await adapter.checkHealth!({ organizationId: "org-1", sessionRef: "inst-1" })).toEqual({
      reachable: true,
      status: "WORKING",
      detail: null,
    });
    status({ connected: true, loggedIn: false });
    expect((await adapter.checkHealth!({ organizationId: "org-1", sessionRef: "inst-1" })).status).toBe("STARTING");
    status({ connected: false, loggedIn: false });
    expect((await adapter.checkHealth!({ organizationId: "org-1", sessionRef: "inst-1" })).status).toBe("STOPPED");
    status({}, 401);
    const failed = await adapter.checkHealth!({ organizationId: "org-1", sessionRef: "inst-1" });
    expect(failed).toMatchObject({ reachable: true, status: "FAILED" });
    status({}, 422);
    expect(await adapter.checkHealth!({ organizationId: "org-1", sessionRef: "inst-1" })).toMatchObject({
      reachable: true,
      status: "FAILED",
    });
    status({}, 500);
    expect(await adapter.checkHealth!({ organizationId: "org-1", sessionRef: "inst-1" })).toMatchObject({
      reachable: false,
      status: null,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("network down");
      }),
    );
    expect(await adapter.checkHealth!({ organizationId: "org-1", sessionRef: "inst-1" })).toMatchObject({
      reachable: false,
      status: null,
    });
    creds.mockResolvedValue(null);
    expect(await adapter.checkHealth!({ organizationId: "org-1", sessionRef: "inst-1" })).toEqual({
      reachable: false,
      status: null,
      detail: "sem_credencial_para_a_sessao",
    });
  });

  it("mídia recebida: referência fzap-media:<id> baixa por /chat/messages/<id>/media com token e teto", async () => {
    const f = vi.fn(
      async () =>
        new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "content-type": "image/jpeg" } }),
    );
    vi.stubGlobal("fetch", f);
    const r = await adapter.fetchInboundMedia!({
      organizationId: "org-1",
      sessionRef: "inst-1",
      url: "fzap-media:ABC123",
      hintMime: "image/jpeg",
    });
    expect(r.mime).toBe("image/jpeg");
    expect(r.buffer.length).toBe(3);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(String(url)).toContain("/chat/messages/ABC123/media");
    expect((init.headers as Record<string, string>).token).toBe("tok-instancia-segredo");
  });

  it("mídia recebida: URL https baixa com guarda e usa hintMime quando não há content-type", async () => {
    const f = vi.fn(async () => new Response(new Uint8Array([9, 8]), { status: 200 }));
    vi.stubGlobal("fetch", f);
    const r = await adapter.fetchInboundMedia!({
      organizationId: "org-1",
      sessionRef: "inst-1",
      url: "https://cdn.exemplo.com/a.ogg",
      hintMime: "audio/ogg",
    });
    expect(r).toMatchObject({ mime: "audio/ogg" });
    expect(r.buffer.length).toBe(2);
    expect(String((f.mock.calls[0] as unknown as [string])[0])).toBe("https://cdn.exemplo.com/a.ogg");
  });
});
