/**
 * A regra do link de mídia que vai ao navegador (`midia-no-navegador.ts`):
 * tipo da lista curta abre na aba; qualquer outro sai como download.
 *
 * O último bloco passa pelo SDK do Storage instalado (transporte sintético,
 * sem rede): é ele quem põe `download` na URL, e é esse parâmetro que faz o
 * Storage responder `Content-Disposition: attachment`.
 */
import { createClient as criarClienteDoSdk } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import { assinarMidiaParaONavegador, exibivelEmLinha } from "./midia-no-navegador";

describe("exibivelEmLinha", () => {
  it.each([
    "image/png",
    "image/jpeg",
    "image/webp",
    "image/gif",
    "application/pdf",
    "audio/ogg; codecs=opus",
    "audio/mpeg",
    "video/mp4",
    " IMAGE/PNG ",
  ])("%j abre na aba", (mime) => {
    expect(exibivelEmLinha(mime)).toBe(true);
  });

  it.each([
    "image/svg+xml",
    "application/xml",
    "text/xml",
    "application/xhtml+xml",
    "text/html",
    "text/plain",
    "application/octet-stream",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "",
    null,
    undefined,
  ])("%j é baixado", (mime) => {
    expect(exibivelEmLinha(mime)).toBe(false);
  });
});

function bucketFalso() {
  return {
    createSignedUrl: vi.fn(async (caminho: string, _s: number, _o?: { download?: string | boolean }) => ({
      data: { signedUrl: `https://storage.test/signed/${caminho}?token=t` },
      error: null,
    })),
  };
}

describe("assinarMidiaParaONavegador", () => {
  it("png: assina sem `download` (abre na aba)", async () => {
    const bucket = bucketFalso();
    const r = await assinarMidiaParaONavegador(bucket as never, "o/c/a.png", 60, { mime: "image/png" });
    expect(bucket.createSignedUrl).toHaveBeenCalledExactlyOnceWith("o/c/a.png", 60, undefined);
    expect(r).toEqual({ url: "https://storage.test/signed/o/c/a.png?token=t" });
  });

  it("svg: assina com `download`, mesmo sem pedido de baixar", async () => {
    const bucket = bucketFalso();
    await assinarMidiaParaONavegador(bucket as never, "o/c/a.svg", 60, { mime: "image/svg+xml" });
    expect(bucket.createSignedUrl).toHaveBeenCalledExactlyOnceWith("o/c/a.svg", 60, { download: true });
  });

  it("xml com nome: o download leva o nome", async () => {
    const bucket = bucketFalso();
    const r = await assinarMidiaParaONavegador(bucket as never, "o/c/a.xml", 60, {
      mime: "application/xml",
      nome: "nota fiscal.xml",
    });
    expect(bucket.createSignedUrl).toHaveBeenCalledExactlyOnceWith("o/c/a.xml", 60, { download: "nota fiscal.xml" });
    expect(new URL((r as { url: string }).url).searchParams.get("download")).toBe("nota fiscal.xml");
  });

  it("png com `baixar`: o pedido do botão vence a lista", async () => {
    const bucket = bucketFalso();
    await assinarMidiaParaONavegador(bucket as never, "o/c/a.png", 60, { mime: "image/png", nome: "foto.png", baixar: true });
    expect(bucket.createSignedUrl).toHaveBeenCalledExactlyOnceWith("o/c/a.png", 60, { download: "foto.png" });
  });

  it("png com nome, sem `baixar`: o nome não transforma a prévia em download", async () => {
    const bucket = bucketFalso();
    await assinarMidiaParaONavegador(bucket as never, "o/c/a.png", 60, { mime: "image/png", nome: "foto.png" });
    expect(bucket.createSignedUrl).toHaveBeenCalledExactlyOnceWith("o/c/a.png", 60, undefined);
  });

  it("falha do Storage vira `erro`, nunca URL", async () => {
    const bucket = { createSignedUrl: vi.fn(async () => ({ data: null, error: { message: "x" } })) };
    expect(await assinarMidiaParaONavegador(bucket as never, "o/c/a.svg", 60, { mime: "image/svg+xml" })).toEqual({
      erro: "x",
    });
  });

  describe("pelo SDK instalado", () => {
    const caminho = "org/conv/arquivo.svg";
    const sdk = criarClienteDoSdk("https://storage.test", "chave-ficticia", {
      auth: { persistSession: false, autoRefreshToken: false, storageKey: "sdk-midia-no-navegador" },
      global: {
        fetch: async () => Response.json({ signedURL: `/object/sign/whatsapp-media/${caminho}?token=tk` }),
      },
    });

    it("svg sai com o parâmetro `download`; png sai sem ele", async () => {
      const bucket = sdk.storage.from("whatsapp-media");
      const svg = await assinarMidiaParaONavegador(bucket, caminho, 60, { mime: "image/svg+xml" });
      const png = await assinarMidiaParaONavegador(bucket, caminho, 60, { mime: "image/png" });
      expect(new URL((svg as { url: string }).url).searchParams.has("download")).toBe(true);
      expect(new URL((png as { url: string }).url).searchParams.has("download")).toBe(false);
    });
  });
});
