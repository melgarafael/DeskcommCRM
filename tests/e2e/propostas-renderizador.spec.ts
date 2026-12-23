/** Exercita o Chromium de verdade; roda na parte do CI que instala o navegador. */
import { createServer } from "node:http";
import { test, expect } from "./helpers/test";
import { extractPdfText } from "../../lib/ai/rag/extractors/pdf";
import { gerarPdfDoHtml } from "../../lib/propostas/html/pdf-do-html";
import { validarHtmlDoModelo } from "../../lib/propostas/html/validar-html";
import { substituirVariaveisEmHtml } from "../../lib/propostas/documento/variaveis";
import { chromium } from "playwright-core";
import { AJUSTAR_TEXTO } from "../../lib/propostas/html/ajustar-texto.mjs";

test.describe("PDF de HTML", () => {
  // O tipo do Next declara NODE_ENV como somente leitura; aqui a troca é deliberada.
  const env = process.env as Record<string, string | undefined>;
  const ambiente = env.NODE_ENV;
  test.beforeAll(() => {
    env.NODE_ENV = "test";
  });
  test.afterAll(() => {
    if (ambiente === undefined) delete env.NODE_ENV;
    else env.NODE_ENV = ambiente;
  });
  test("ajusta somente o texto marcado, com JavaScript da página ainda bloqueado", async () => {
    const browser = await chromium.launch();
    try {
      // dispensa-da-espera: contexto SEM JavaScript que só recebe HTML por `setContent`; não abre página do app, então não há streaming SSR.
      const contexto = await browser.newContext({ javaScriptEnabled: false });
      const pagina = await contexto.newPage();
      await pagina.setContent(
        '<span id="largura" data-fit-text="true" style="display:block;width:80px;white-space:nowrap;font-size:30px">Nome completo do cliente</span>' +
          '<div id="altura" data-fit-text="true" style="width:110px;height:55px;font-size:30px;overflow:hidden">Nome completo do cliente</div>' +
          '<span id="centralizado" data-fit-text="true" style="display:flex;align-items:center;justify-content:center;overflow:hidden;width:206.11px;height:83.56px;line-height:1;font-size:88.03px;font-family:Arial,Helvetica,sans-serif;font-weight:800;letter-spacing:-.02em;white-space:nowrap">20%</span>' +
          '<span id="fixo" style="display:block;width:80px;white-space:nowrap;font-size:30px">Texto sem ajuste</span>' +
          '<script>document.body.dataset.executou="sim"</script>',
      );
      expect(await pagina.locator("#largura").evaluate((e) => e.scrollWidth > e.clientWidth)).toBe(
        true,
      );
      expect(await pagina.locator("#altura").evaluate((e) => e.scrollHeight > e.clientHeight)).toBe(
        true,
      );
      const textoCabe = () =>
        pagina.locator("#centralizado").evaluate((e) => {
          const intervalo = document.createRange();
          intervalo.selectNodeContents(e);
          const texto = intervalo.getBoundingClientRect();
          const caixa = e.getBoundingClientRect();
          return texto.top >= caixa.top - 0.5 && texto.bottom <= caixa.bottom + 0.5;
        });
      expect(await textoCabe()).toBe(false);
      await pagina.evaluate(AJUSTAR_TEXTO);
      expect(await textoCabe()).toBe(true);
      expect(
        await pagina.locator("#altura").evaluate((e) => e.scrollHeight <= e.clientHeight),
      ).toBe(true);
      expect(await pagina.locator("#fixo").evaluate((e) => getComputedStyle(e).fontSize)).toBe(
        "30px",
      );
      expect(await pagina.locator("#largura").evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(
        true,
      );
      expect(await pagina.locator("body").getAttribute("data-executou")).toBeNull();
    } finally {
      await browser.close();
    }
  });
  test("preenche dados reais como texto e preserva pendências no PDF", async () => {
    const validado = validarHtmlDoModelo(
      "<style>@page { size: A4; } h1 { color: #123456; }</style><h1>Proposta</h1><p>{{client.name}} — {{lead.plano}}</p>",
    );
    expect(validado.ok).toBe(true);
    if (!validado.ok) return;
    const preenchido = substituirVariaveisEmHtml(validado.html, {
      client: { name: "Maria & Filhos" },
      lead: {},
    });
    const texto = await extractPdfText(await gerarPdfDoHtml(preenchido.textoRenderizado));
    expect(texto).toContain("Maria & Filhos");
    expect(texto).toContain("[a definir]");
    expect(preenchido.faltantes).toEqual(["lead.plano"]);
  });
  test("renderiza o texto e impede JavaScript e chamadas ao servidor local", async () => {
    let acessos = 0;
    const servidor = createServer((_req, res) => {
      acessos++;
      res.end("indesejado");
    });
    await new Promise<void>((resolve) => servidor.listen(0, "127.0.0.1", resolve));
    try {
      const endereco = servidor.address();
      if (!endereco || typeof endereco === "string") throw new Error("servidor sem porta");
      const svg = Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg"><image href="http://127.0.0.1:${endereco.port}/svg" width="10" height="10"/></svg>`,
      ).toString("base64");
      const html = `<style>p { background-image: image-set("http://127.0.0.1:${endereco.port}/css" 1x); }</style><p>Proposta para Maria</p><img src="http://127.0.0.1:${endereco.port}/imagem"><img src="data:image/svg+xml;base64,${svg}"><script>document.body.innerText='executou'</script>`;
      const texto = await extractPdfText(await gerarPdfDoHtml(html));
      expect(texto).toContain("Proposta para Maria");
      expect(texto).not.toContain("executou");
      expect(acessos).toBe(0);
    } finally {
      await new Promise<void>((resolve, reject) =>
        servidor.close((erro) => (erro ? reject(erro) : resolve())),
      );
    }
  });
});
