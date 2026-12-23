import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fetchWahaMedia } from "@/lib/messaging/media/waha-source";
import { MediaTooLargeError } from "@/lib/messaging/media/types";

const WAHA_BASE = "http://localhost:3030";
const SESSAO = "org_1a2b3c4d";
const ARQUIVO = `/api/files/${SESSAO}/false_5511900000001@c.us_3EB0AAA.jpg`;

describe("fetchWahaMedia", () => {
  beforeEach(() => {
    vi.stubEnv("WAHA_API_BASE_URL", WAHA_BASE);
    vi.stubEnv("WAHA_API_KEY", "hash123");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("baixa a mídia com X-Api-Key e retorna buffer + mime", async () => {
    const bytes = new Uint8Array([1, 2, 3]).buffer;
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(bytes, { status: 200, headers: { "content-type": "image/jpeg" } }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const media = await fetchWahaMedia(`${WAHA_BASE}${ARQUIVO}`, SESSAO);
    expect(media.mime).toBe("image/jpeg");
    expect(media.buffer.byteLength).toBe(3);
    expect(fetchMock).toHaveBeenCalledWith(
      `${WAHA_BASE}${ARQUIVO}`,
      expect.objectContaining({ headers: { "X-Api-Key": "hash123" }, redirect: "manual" }),
    );
  });

  it("reescreve a porta interna anunciada pelo WAHA p/ a base real", async () => {
    // WAHA anuncia localhost:3000 (porta interna do container); no host é 3030.
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(new ArrayBuffer(2), { status: 200, headers: { "content-type": "image/webp" } }),
      );
    vi.stubGlobal("fetch", fetchMock);

    await fetchWahaMedia(`http://localhost:3000/api/files/${SESSAO}/sticker.webp`, SESSAO);
    expect(fetchMock).toHaveBeenCalledWith(
      `${WAHA_BASE}/api/files/${SESSAO}/sticker.webp`,
      expect.anything(),
    );
  });

  it("propaga status HTTP de erro", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 404 })));
    await expect(fetchWahaMedia(`${WAHA_BASE}${ARQUIVO}`, SESSAO)).rejects.toThrow(
      "waha_media_404",
    );
  });

  it("rejeita mídia acima de 50MB", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(new ArrayBuffer(8), {
          status: 200,
          headers: { "content-type": "video/mp4", "content-length": String(60 * 1024 * 1024) },
        }),
      ),
    );
    await expect(fetchWahaMedia(`${WAHA_BASE}${ARQUIVO}`, SESSAO)).rejects.toThrow(
      MediaTooLargeError,
    );
  });

  it("usa hintMime quando o content-type vem vazio", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(new ArrayBuffer(2), { status: 200 })),
    );
    const media = await fetchWahaMedia(`${WAHA_BASE}${ARQUIVO}`, SESSAO, "audio/ogg; codecs=opus");
    expect(media.mime).toBe("audio/ogg; codecs=opus");
  });

  it("mapeia mediaUrl malformada p/ waha_media_untrusted_host", async () => {
    await expect(fetchWahaMedia("not-a-url", SESSAO)).rejects.toThrow("waha_media_untrusted_host");
  });

  describe("a mídia vem do endereço de arquivos do canal", () => {
    const chamadas = () => {
      const fetchMock = vi.fn(async (_url: string) => new Response(new ArrayBuffer(2), { status: 200 }));
      vi.stubGlobal("fetch", fetchMock);
      return fetchMock;
    };
    const nome = "false_120363000000000000@g.us_3EB0AAA_5511900000001@c.us.oga";

    it.each([
      ["disco ou Postgres", WAHA_BASE, `http://localhost:3000/api/files/${SESSAO}/${nome}`, `/api/files/${SESSAO}/${nome}`],
      ["arroba codificada", WAHA_BASE, `http://localhost:3000/api/files/${SESSAO}/a%40c.us_1.jpg`, `/api/files/${SESSAO}/a%40c.us_1.jpg`],
      ["mime desconhecido (extensão `false`)", WAHA_BASE, `http://localhost:3000/api/files/${SESSAO}/a.false`, `/api/files/${SESSAO}/a.false`],
      ["S3 servido pelo WAHA", WAHA_BASE, `http://localhost:3000/api/s3/midias/${SESSAO}/${nome}`, `/api/s3/midias/${SESSAO}/${nome}`],
      ["subcaminho nos dois lados", `${WAHA_BASE}/waha`, `https://crm.exemplo/waha/api/files/${SESSAO}/${nome}`, `/api/files/${SESSAO}/${nome}`],
      ["subcaminho só na nossa base, com barra no fim", `${WAHA_BASE}/waha/`, `http://localhost:3000/api/files/${SESSAO}/${nome}`, `/api/files/${SESSAO}/${nome}`],
      ["subcaminho só no anunciado", WAHA_BASE, `https://crm.exemplo/waha/api/files/${SESSAO}/${nome}`, `/api/files/${SESSAO}/${nome}`],
      ["query é descartada", WAHA_BASE, `http://localhost:3000/api/files/${SESSAO}/${nome}?q=1#x`, `/api/files/${SESSAO}/${nome}`],
      ["só o caminho do arquivo é aproveitado", WAHA_BASE, `http://exemplo.com//pasta/api/files/${SESSAO}/${nome}`, `/api/files/${SESSAO}/${nome}`],
    ])("aceita: %s", async (_rotulo, base, anunciada, caminho) => {
      vi.stubEnv("WAHA_API_BASE_URL", base);
      const fetchMock = chamadas();
      await fetchWahaMedia(anunciada, SESSAO);
      expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([`${base.replace(/\/$/, "")}${caminho}`]);
    });

    it.each([
      "/api/exemplo",
      `/api/exemplo?x=/api/files/${SESSAO}/a.jpg`,
      `/api/exemplo#/api/files/${SESSAO}/a.jpg`,
      "//exemplo/a.jpg",
      "/api/files/org_99999999/a.jpg",
      "/api/s3/midias/org_99999999/a.jpg",
      `/api/files/${SESSAO}_2/a.jpg`,
      "/api/files/a.jpg",
      `/api/files/${SESSAO}/`,
      `/api/files/${SESSAO}/../org_99999999/a.jpg`,
      `/api/files/${SESSAO}/%2e%2e/%2e%2e/exemplo`,
      `/api/files/${SESSAO}/..%2forg_99999999%2fa.jpg`,
      `/api/files/${SESSAO}\\..\\org_99999999\\a.jpg`,
      `/api/files/${SESSAO}/..%5corg_99999999%5ca.jpg`,
      `/api/files/${SESSAO}/..%252forg_99999999%252fa.jpg`,
      `/api/files/${SESSAO}/%zz.jpg`,
      `/api/files/${SESSAO}/a%00.jpg`,
      `/api/s3/..%2ffiles/${SESSAO}/a.jpg`,
    ])("fora do formato não é buscado: %s", async (caminho) => {
      const fetchMock = chamadas();
      await expect(fetchWahaMedia(`https://exemplo.com${caminho}`, SESSAO)).rejects.toThrow(
        "waha_media_untrusted_host",
      );
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("não segue redirecionamento", async () => {
      const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
        new Response(null, { status: 302, headers: { location: "http://outro.exemplo/a" } }),
      );
      vi.stubGlobal("fetch", fetchMock);
      await expect(fetchWahaMedia(`${WAHA_BASE}${ARQUIVO}`, SESSAO)).rejects.toThrow("waha_media_302");
      expect(fetchMock.mock.calls.map((c) => c[1]?.redirect)).toEqual(["manual"]);
    });

    it("o adapter do canal passa a própria sessão", async () => {
      const fetchMock = chamadas();
      const { wahaAdapter } = await import("@/lib/channels/adapters/waha");
      const baixar = (sessionRef: string) =>
        wahaAdapter.fetchInboundMedia!({ organizationId: "org", sessionRef, url: `${WAHA_BASE}${ARQUIVO}` });
      await expect(baixar("org_99999999")).rejects.toThrow("waha_media_untrusted_host");
      expect(fetchMock).not.toHaveBeenCalled();
      await baixar(SESSAO);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });
});
