import { afterEach, describe, expect, it, vi } from "vitest";

import { normalizarBaseUrl, fzapRequest } from "@/lib/channels/fzap/http";

afterEach(() => vi.unstubAllGlobals());

describe("URL e cliente HTTP FZAP", () => {
  it("normaliza http/https sem barra e recusa esquema/host inválido", () => {
    expect(normalizarBaseUrl("https://fzap.exemplo.com/")).toBe("https://fzap.exemplo.com");
    expect(normalizarBaseUrl("http://10.0.0.1:8080///")).toBeNull();
    expect(normalizarBaseUrl("ftp://fzap.exemplo.com")).toBeNull();
    expect(normalizarBaseUrl("https://user:pass@fzap.exemplo.com")).toBeNull();
    expect(normalizarBaseUrl("não é url")).toBeNull();
  });

  it("usa header token na instância e Authorization no admin, sem token em URL/log", async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ success: true, data: { connected: true } }), { status: 200 }));
    const r = await fzapRequest<{ connected: boolean }>({
      baseUrl: "https://fzap.exemplo.com",
      auth: { kind: "instance", token: "tok-inst" },
      method: "GET",
      path: "/session/status",
      fetchImpl: f as unknown as typeof fetch,
    });
    expect(r).toEqual({ ok: true, status: 200, data: { connected: true } });
    const [, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>).token).toBe("tok-inst");
    expect((init.headers as Record<string, string>).Authorization).toBeUndefined();

    await fzapRequest({
      baseUrl: "https://fzap.exemplo.com",
      auth: { kind: "admin", token: "tok-admin" },
      method: "POST",
      path: "/admin/users",
      body: { name: "x", token: "y" },
      fetchImpl: f as unknown as typeof fetch,
    });
    const [, init2] = f.mock.calls[1] as unknown as [string, RequestInit];
    expect((init2.headers as Record<string, string>).Authorization).toBe("tok-admin");
    expect((init2.headers as Record<string, string>).token).toBeUndefined();
  });

  it("mapeia 401/403 → credencial, 409 desconectado, 422 destino inválido, 429 desacelerar, 5xx/rede", async () => {
    const casos: Array<[number, string, string]> = [
      [401, "credencial", "no"],
      [403, "credencial", "no"],
      [409, "desconectado", "no"],
      [422, "destino_invalido", "no"],
      [429, "desacelerar", "no"],
      [500, "rede", "no"],
      [302, "redirecionamento", "no"],
    ];
    for (const [status, motivo] of casos) {
      const f = vi.fn(async () =>
        status === 302
          ? new Response(null, { status, headers: { location: "https://outro" } })
          : new Response(JSON.stringify({ success: false, error: "erro" }), { status }),
      );
      const r = await fzapRequest({
        baseUrl: "https://fzap.exemplo.com",
        auth: { kind: "instance", token: "tok" },
        method: "POST",
        path: "/chat/send/text",
        body: {},
        fetchImpl: f as unknown as typeof fetch,
      });
      expect(r.ok, `${status}`).toBe(false);
      if (!r.ok) {
        expect(r.motivo, `${status}`).toBe(motivo);
        expect(r.detalhe).not.toContain("tok");
      }
    }
  });

  it("resposta 2xx sem envelope {success:true, data} é contrato violado, não sucesso", async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ oi: true }), { status: 200 }));
    const r = await fzapRequest({
      baseUrl: "https://fzap.exemplo.com",
      auth: { kind: "instance", token: "tok" },
      method: "GET",
      path: "/session/status",
      fetchImpl: f as unknown as typeof fetch,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.motivo).toBe("contrato");
  });
});
