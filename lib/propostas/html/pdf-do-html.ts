import { chromium, type Browser } from "playwright-core";
import { request } from "node:http";
import { AJUSTAR_TEXTO } from "./ajustar-texto.mjs";

const LIMITE_MS = 10_000;
let fila: Promise<unknown> = Promise.resolve();

function gerarNoServico(html: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        socketPath: "/run/proposta-pdf/renderer.sock",
        path: "/pdf",
        method: "POST",
        timeout: LIMITE_MS,
      },
      (res) => {
        const partes: Buffer[] = [];
        let tamanho = 0;
        res.on("data", (parte: Buffer) => {
          tamanho += parte.length;
          if (tamanho > 20 * 1024 * 1024) {
            req.destroy(new Error("PDF ultrapassa o limite permitido."));
            return;
          }
          partes.push(parte);
        });
        res.on("end", () =>
          res.statusCode === 200
            ? resolve(Buffer.concat(partes))
            : reject(new Error("Não foi possível gerar o PDF da proposta.")),
        );
        res.on("error", reject);
      },
    );
    req.on("timeout", () => req.destroy(new Error("Tempo limite para gerar o PDF da proposta.")));
    req.on("error", reject);
    req.end(html, "utf8");
  });
}

/** Um Chromium por vez por processo: uma proposta não ocupa a instância inteira. */
export function gerarPdfDoHtml(html: string): Promise<Buffer> {
  // Em produção, nunca execute Chromium junto das credenciais e da rede do app.
  if (process.env.NODE_ENV === "production") return gerarNoServico(html);
  const prazo = Date.now() + LIMITE_MS;
  const trabalho = fila.then(async () => {
    const restante = prazo - Date.now();
    if (restante <= 0) throw new Error("Tempo limite para gerar o PDF da proposta.");
    let browser: Browser | undefined;
    let expirou = false;
    const timer = setTimeout(() => {
      expirou = true;
      void browser?.close().catch(() => undefined);
    }, restante);
    try {
      browser = await chromium.launch({
        headless: true,
        // A suíte usa o navegador do runner, que pode não permitir user namespaces.
        // Fora dos testes, a execução local mantém a sandbox do Chromium.
        chromiumSandbox: process.env.NODE_ENV !== "test",
        timeout: restante,
        args: ["--disable-background-networking", "--host-resolver-rules=MAP * ~NOTFOUND"],
      });
      if (expirou) throw new Error("Tempo limite para gerar o PDF da proposta.");
      const contexto = await browser.newContext({
        javaScriptEnabled: false,
        serviceWorkers: "block",
      });
      // Bloqueia inclusive IPs literais, file:// e redirecionamentos. `data:`
      // é resolvido pelo navegador sem uma solicitação de rede.
      await contexto.route("**/*", (rota) => rota.abort("blockedbyclient"));
      const pagina = await contexto.newPage();
      pagina.setDefaultTimeout(Math.max(1, prazo - Date.now()));
      await pagina.setContent(html, {
        waitUntil: "load",
        timeout: Math.max(1, prazo - Date.now()),
      });
      await pagina.emulateMedia({ media: "print" });
      await pagina.evaluate(AJUSTAR_TEXTO);
      const pdf = await pagina.pdf({
        format: "A4",
        printBackground: true,
        preferCSSPageSize: true,
      });
      if (expirou) throw new Error("Tempo limite para gerar o PDF da proposta.");
      return Buffer.from(pdf);
    } finally {
      clearTimeout(timer);
      await browser?.close().catch(() => undefined);
    }
  });
  fila = trabalho.catch(() => undefined);
  return trabalho;
}
