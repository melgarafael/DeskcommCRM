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

import { assinarMidiaParaONavegador, cabecalhosDoArquivo, exibivelEmLinha } from "./midia-no-navegador";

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
    "video/webm; codecs=vp9",
    " IMAGE/PNG ",
    "Audio/OGG;Codecs=opus",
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
    "audio/ogg,image/png",
    "audio/ogg;codecs=opus,image/png",
    "video/mp4 , image/png",
    "image/png,",
    "audio/ogg image/png",
    "audio/ogg\nimage/png",
    "audio/desconhecido",
    "video/desconhecido",
    "",
    null,
    undefined,
  ])("%j é baixado", (mime) => {
    expect(exibivelEmLinha(mime)).toBe(false);
  });

  it("o cabeçalho leva o tipo canônico; fora da lista, como anexo", () => {
    expect(cabecalhosDoArquivo("APPLICATION/PDF")).toEqual({ "Content-Type": "application/pdf" });
    expect(cabecalhosDoArquivo("audio/ogg; codecs=opus")).toEqual({ "Content-Type": "audio/ogg; codecs=opus" });
    expect(cabecalhosDoArquivo("text/html")).toEqual({
      "Content-Type": "text/html", "Content-Disposition": "attachment",
    });
    expect(cabecalhosDoArquivo("audio/ogg,image/png")).toEqual({
      "Content-Type": "application/octet-stream", "Content-Disposition": "attachment",
    });
  });
});

/** `tipoDoObjeto` é o `contentType` que o Storage guardou para o objeto. */
function bucketFalso(tipoDoObjeto: string | null = "image/png") {
  return {
    createSignedUrl: vi.fn(async (caminho: string, _s: number, _o?: { download?: string | boolean }) => ({
      data: { signedUrl: `https://storage.test/signed/${caminho}?token=t` },
      error: null,
    })),
    info: vi.fn(async (_caminho: string) => ({ data: { contentType: tipoDoObjeto ?? undefined }, error: null })),
  };
}

describe("assinarMidiaParaONavegador", () => {
  it("png: assina sem `download` (abre na aba)", async () => {
    const bucket = bucketFalso();
    const r = await assinarMidiaParaONavegador(bucket as never, "o/c/a.png", 60, { mime: "image/png" });
    expect(bucket.createSignedUrl).toHaveBeenCalledExactlyOnceWith("o/c/a.png", 60, undefined);
    expect(r).toEqual({ url: "https://storage.test/signed/o/c/a.png?token=t" });
  });

  it("svg: assina com `download`, mesmo sem pedido de baixar — e nem consulta o objeto", async () => {
    const bucket = bucketFalso("image/svg+xml");
    await assinarMidiaParaONavegador(bucket as never, "o/c/a.svg", 60, { mime: "image/svg+xml" });
    expect(bucket.createSignedUrl).toHaveBeenCalledExactlyOnceWith("o/c/a.svg", 60, { download: true });
    expect(bucket.info).not.toHaveBeenCalled();
  });

  it("linha e objeto na lista: abre na aba, e o objeto foi consultado pelo caminho", async () => {
    const bucket = bucketFalso("image/jpeg");
    const r = await assinarMidiaParaONavegador(bucket as never, "o/c/a.png", 60, { mime: "image/png" });
    expect(bucket.info).toHaveBeenCalledExactlyOnceWith("o/c/a.png");
    expect(bucket.createSignedUrl).toHaveBeenCalledExactlyOnceWith("o/c/a.png", 60, undefined);
    expect(r).toEqual({ url: "https://storage.test/signed/o/c/a.png?token=t" });
  });

  it.each(["text/html", "image/svg+xml", "application/xhtml+xml"])(
    "[DISCRIMINA] linha diz png, objeto guardado é %s: download",
    async (tipo) => {
      const bucket = bucketFalso(tipo);
      await assinarMidiaParaONavegador(bucket as never, "o/c/a.png", 60, { mime: "image/png" });
      expect(bucket.createSignedUrl).toHaveBeenCalledExactlyOnceWith("o/c/a.png", 60, { download: true });
    },
  );

  it("[DISCRIMINA] objeto sem tipo guardado: download", async () => {
    const bucket = bucketFalso(null);
    await assinarMidiaParaONavegador(bucket as never, "o/c/a.png", 60, { mime: "image/png" });
    expect(bucket.createSignedUrl).toHaveBeenCalledExactlyOnceWith("o/c/a.png", 60, { download: true });
  });

  it.each([
    ["erro do Storage", async () => ({ data: null, error: { message: "not found" } })],
    ["exceção", async () => Promise.reject(new Error("rede"))],
  ])("[DISCRIMINA] consulta ao objeto falha (%s): download", async (_rotulo, info) => {
    const bucket = { ...bucketFalso(), info: vi.fn(info) };
    await assinarMidiaParaONavegador(bucket as never, "o/c/a.png", 60, { mime: "image/png", nome: "foto.png" });
    expect(bucket.createSignedUrl).toHaveBeenCalledExactlyOnceWith("o/c/a.png", 60, { download: "foto.png" });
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
        // `object/info` devolve o tipo guardado do objeto; o resto é a assinatura.
        fetch: async (url: string | URL | Request) =>
          String(url instanceof Request ? url.url : url).includes("/object/info/")
            ? Response.json({ name: caminho, content_type: "image/png" })
            : Response.json({ signedURL: `/object/sign/whatsapp-media/${caminho}?token=tk` }),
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
