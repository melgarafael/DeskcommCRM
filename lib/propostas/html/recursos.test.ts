// @vitest-environment node
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { guardarImagensDoLayout, incorporarRecursosDoHtml, prepararHtmlDoModelo, caminhoDoRecurso, MAXIMO_RECURSOS } from "./recursos";
import { validarHtmlDoModelo } from "./validar-html";

const ID = "11111111-1111-4111-8111-111111111111.png";
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const arquivo = (nome = "logo.png", bytes = png) => new File([new Uint8Array(bytes)], nome, { type: "image/png" });
function banco() {
  const objetos = new Map<string, Blob>();
  const upload = vi.fn(async (p: string, bytes: Buffer, _opcoes: unknown) => { objetos.set(p, new Blob([new Uint8Array(bytes)])); return { error: null }; });
  const download = vi.fn(async (p: string) => ({ data: objetos.get(p) ?? null, error: null }));
  const remove = vi.fn(async (ps: string[]) => { ps.forEach((p) => objetos.delete(p)); return { error: null }; });
  const from = vi.fn(() => ({ upload, download, remove }));
  return { db: { storage: { from } } as unknown as SupabaseClient, objetos, upload, download, remove, from };
}

describe("recursos privados do layout", () => {
  it("guarda imagem pelo nome e incorpora os mesmos bytes sem URL externa", async () => {
    const b = banco();
    const html = await guardarImagensDoLayout(b.db, "org-1", '<p>logo.png</p><img src="logo.png">', [arquivo()]);
    expect(html).toContain("<p>logo.png</p>");
    expect(html).toMatch(/src="cid:[^"]+\.png"/);
    expect(b.upload.mock.calls[0]?.[0]).toMatch(/^org-1\//);
    expect(b.from).toHaveBeenCalledWith("proposta-layouts");
    expect(await incorporarRecursosDoHtml(b.db, "org-1", html)).toContain(`data:image/png;base64,${png.toString("base64")}`);
    expect(validarHtmlDoModelo(html).ok).toBe(true);
  });
  it("resolve src sem aspas, caminho ./ e fundo CSS, preservando a variável", async () => {
    const b = banco();
    const html = await guardarImagensDoLayout(b.db, "org-1", '<style>p {background:url("./logo.png")}</style><img src=logo.png><p>{{client.name}}</p>', [arquivo()]);
    expect(html).not.toContain('src="logo.png"');
    expect(html).toContain("{{client.name}}");
    expect(html).toMatch(/background:url\("cid:[^"]+\.png"\)/);
  });
  it("também guarda imagens base64 ao salvar o modelo", async () => {
    const b = banco();
    const html = await prepararHtmlDoModelo(b.db, "org-1", `<img src="data:image/png;base64,${png.toString("base64")}">`);
    expect(html).toContain("cid:");
    expect(html).not.toContain("base64");
    expect(b.upload).toHaveBeenCalledTimes(1);
  });
  it("o prefixo de leitura vem da organização ativa, nunca do HTML", async () => {
    const b = banco();
    b.objetos.set(`org-1/${ID}`, new Blob([png]));
    await expect(incorporarRecursosDoHtml(b.db, "org-2", `<img src="cid:${ID}">`)).rejects.toThrow("carregar uma imagem");
    expect(b.download).toHaveBeenCalledWith(`org-2/${ID}`);
    expect(b.download).not.toHaveBeenCalledWith(`org-1/${ID}`);
  });
  it.each(["../segredo.png", "org-2/arquivo.png", `${ID}/../x`, "https://exemplo.com/a.png"])("recusa caminho livre: %s", (nome) => {
    expect(() => caminhoDoRecurso("org-1", nome)).toThrow();
    expect(validarHtmlDoModelo(`<img src="cid:${nome}">`).ok).toBe(false);
  });
  it("recusa imagem com tipo declarado falso antes de escrever", async () => {
    const b = banco();
    await expect(guardarImagensDoLayout(b.db, "org-1", '<img src="logo.png">', [arquivo("logo.png", Buffer.from("<script>x</script>"))])).rejects.toThrow("Envie imagens");
    expect(b.upload).not.toHaveBeenCalled();
  });
  it("recusa SVG que busca rede ou executa código", async () => {
    const b = banco();
    await expect(guardarImagensDoLayout(b.db, "org-1", '<img src="logo.svg">', [arquivo("logo.svg", Buffer.from('<svg><image href="https://exemplo.com/a"/></svg>'))])).rejects.toThrow();
    expect(b.upload).not.toHaveBeenCalled();
  });
  it("recusa HTML inseguro antes do primeiro upload", async () => {
    const b = banco();
    await expect(guardarImagensDoLayout(b.db, "org-1", '<script>x</script><img src="logo.png">', [arquivo()])).rejects.toThrow();
    expect(b.upload).not.toHaveBeenCalled();
  });
  it("limita a soma dos arquivos, mesmo quando cada um cabe", async () => {
    const b = banco();
    const grande = Buffer.concat([png, Buffer.alloc(3 * 1024 * 1024)]);
    await expect(guardarImagensDoLayout(b.db, "org-1", '<img src="a.png"><img src="b.png">', [arquivo("a.png", grande), arquivo("b.png", grande)])).rejects.toThrow("5 MB");
    expect(b.upload).not.toHaveBeenCalled();
  });
  it("soma imagens existentes e novas e remove o lote recusado", async () => {
    const b = banco();
    const grande = Buffer.concat([png, Buffer.alloc(3 * 1024 * 1024)]);
    b.objetos.set(`org-1/${ID}`, new Blob([grande]));
    await expect(guardarImagensDoLayout(b.db, "org-1", `<img src="cid:${ID}"><img src="logo.png">`, [arquivo("logo.png", grande)])).rejects.toThrow("5 MB");
    expect(b.remove).toHaveBeenCalledTimes(1);
    expect(b.objetos.size).toBe(1);
  });
  it("limita expansão de um recurso repetido antes de construir a string", async () => {
    const b = banco();
    b.objetos.set(`org-1/${ID}`, new Blob([Buffer.concat([png, Buffer.alloc(MAXIMO_RECURSOS - png.length)])]));
    await expect(incorporarRecursosDoHtml(b.db, "org-1", `<img src="cid:${ID}">`.repeat(3))).rejects.toThrow("8 MB");
  });
  it("não guarda imagens não usadas e recusa nomes ambíguos", async () => {
    const b = banco();
    await expect(guardarImagensDoLayout(b.db, "org-1", "<p>Sem imagens</p>", [arquivo()])).rejects.toThrow("não usa nenhuma");
    await expect(guardarImagensDoLayout(b.db, "org-1", '<img src="logo.png">', [arquivo(), arquivo()])).rejects.toThrow("nomes diferentes");
    expect(b.upload).not.toHaveBeenCalled();
  });
});
