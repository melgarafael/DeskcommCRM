// @vitest-environment node
import { createServer } from "node:http";
import { describe, expect, it } from "vitest";
import { extractPdfText } from "@/lib/ai/rag/extractors/pdf";
import { gerarPdfDoHtml } from "./pdf-do-html";
import { validarHtmlDoModelo } from "./validar-html";
import { substituirVariaveisEmHtml } from "../documento/variaveis";
import { chromium } from "playwright-core";
import { AJUSTAR_TEXTO } from "./ajustar-texto.mjs";

describe("PDF de HTML", () => {
  it("ajusta somente o texto marcado, com JavaScript da página ainda bloqueado", async () => {
    const browser = await chromium.launch();
    try {
      const contexto = await browser.newContext({ javaScriptEnabled: false });
      const pagina = await contexto.newPage();
      await pagina.setContent('<span data-fit-text="true" style="display:block;width:80px;white-space:nowrap;font-size:30px">Nome completo do cliente</span><script>document.body.dataset.executou="sim"</script>');
      expect(await pagina.locator("span").evaluate((e) => e.scrollWidth > e.clientWidth)).toBe(true);
      await pagina.evaluate(AJUSTAR_TEXTO);
      expect(await pagina.locator("span").evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
      expect(await pagina.locator("body").getAttribute("data-executou")).toBeNull();
    } finally { await browser.close(); }
  });
  it("preenche dados reais como texto e preserva pendências no PDF", async () => {
    const validado = validarHtmlDoModelo('<style>@page { size: A4; } h1 { color: #123456; }</style><h1>Proposta</h1><p>{{client.name}} — {{lead.plano}}</p>');
    expect(validado.ok).toBe(true);
    if (!validado.ok) return;
    const preenchido = substituirVariaveisEmHtml(validado.html, { client: { name: "Maria & Filhos" }, lead: {} });
    const texto = await extractPdfText(await gerarPdfDoHtml(preenchido.textoRenderizado));
    expect(texto).toContain("Maria & Filhos");
    expect(texto).toContain("[a definir]");
    expect(preenchido.faltantes).toEqual(["lead.plano"]);
  }, 20_000);
  it("renderiza o texto e impede JavaScript e chamadas ao servidor local", async () => {
    let acessos = 0;
    const servidor = createServer((_req, res) => { acessos++; res.end("indesejado"); });
    await new Promise<void>((resolve) => servidor.listen(0, "127.0.0.1", resolve));
    try {
      const endereco = servidor.address();
      if (!endereco || typeof endereco === "string") throw new Error("servidor sem porta");
      const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg"><image href="http://127.0.0.1:${endereco.port}/svg" width="10" height="10"/></svg>`).toString("base64");
      const html = `<style>p { background-image: image-set("http://127.0.0.1:${endereco.port}/css" 1x); }</style><p>Proposta para Maria</p><img src="http://127.0.0.1:${endereco.port}/imagem"><img src="data:image/svg+xml;base64,${svg}"><script>document.body.innerText='executou'</script>`;
      const texto = await extractPdfText(await gerarPdfDoHtml(html));
      expect(texto).toContain("Proposta para Maria");
      expect(texto).not.toContain("executou");
      expect(acessos).toBe(0);
    } finally {
      await new Promise<void>((resolve, reject) => servidor.close((erro) => erro ? reject(erro) : resolve()));
    }
  }, 20_000);
});
