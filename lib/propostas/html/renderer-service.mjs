import { createServer } from "node:http";
import { mkdirSync, unlinkSync } from "node:fs";
import { chromium } from "playwright-core";
import { AJUSTAR_TEXTO } from "./ajustar-texto.mjs";

// Processo sem rede, sem env_file e sem volumes do app; a única porta é o
// socket compartilhado. O contêiner limita RAM, PIDs e escrita ao /tmp.
const socket = "/run/proposta-pdf/renderer.sock";
try { unlinkSync(socket); } catch (error) { if (error?.code !== "ENOENT") throw error; }
process.umask(0o077);
// Fontconfig precisa de cache gravável no contêiner somente leitura.
// O tmpfs do serviço oferece esse espaço sem compartilhar arquivos com o app.
process.env.XDG_CACHE_HOME = "/tmp/proposta-pdf-cache";
mkdirSync(process.env.XDG_CACHE_HOME, { recursive: true, mode: 0o700 });
let fila = Promise.resolve();

async function renderizar(html, prazo) {
  const restante = prazo - Date.now();
  if (restante <= 0) throw new Error("Tempo limite.");
  let browser;
  let expirou = false;
  const timer = setTimeout(() => { expirou = true; void browser?.close().catch(() => undefined); }, restante);
  try {
    browser = await chromium.launch({ executablePath: "/usr/bin/chromium-browser", headless: true, timeout: restante,
      args: ["--disable-background-networking", "--host-resolver-rules=MAP * ~NOTFOUND"] });
    if (expirou) throw new Error("Tempo limite.");
    const contexto = await browser.newContext({ javaScriptEnabled: false, serviceWorkers: "block" });
    await contexto.route("**/*", (rota) => rota.abort("blockedbyclient"));
    const pagina = await contexto.newPage();
    await pagina.setContent(html, { waitUntil: "load", timeout: Math.max(1, prazo - Date.now()) });
    await pagina.emulateMedia({ media: "print" });
    await pagina.evaluate(AJUSTAR_TEXTO);
    const pdf = await pagina.pdf({ format: "A4", printBackground: true, preferCSSPageSize: true });
    if (expirou) throw new Error("Tempo limite.");
    return pdf;
  } finally {
    clearTimeout(timer);
    await browser?.close().catch(() => undefined);
  }
}

createServer((req, res) => {
  if (req.method !== "POST" || req.url !== "/pdf") { res.writeHead(404).end(); return; }
  const partes = [];
  let tamanho = 0;
  req.on("data", (parte) => {
    tamanho += parte.length;
    if (tamanho > 8 * 1024 * 1024) { res.writeHead(413).end(); req.destroy(); return; }
    partes.push(parte);
  });
  req.on("error", () => { if (!res.destroyed && !res.headersSent) res.writeHead(400).end(); });
  req.on("end", () => {
    const html = Buffer.concat(partes).toString("utf8");
    const prazo = Date.now() + 10_000;
    const trabalho = fila.then(() => renderizar(html, prazo));
    fila = trabalho.catch(() => undefined);
    trabalho.then((pdf) => { if (!res.destroyed) res.writeHead(200, { "Content-Type": "application/pdf" }).end(pdf); })
      .catch(() => { if (!res.destroyed) res.writeHead(500).end(); });
  });
}).listen(socket);
