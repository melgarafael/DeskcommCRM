// tests/unit/cabecalhos-de-seguranca-do-painel.test.ts
//
// Os cabeçalhos vivem na configuração do Next, que só é exercitada num servidor
// de verdade: um erro aqui não aparece em teste de componente nem em typecheck,
// e chega em produção com o painel aceitando ser embutido ou servido em http.
// Este teste lê a MESMA função que o Next lê no boot.
import { describe, expect, it } from "vitest";

import nextConfig from "../../next.config";

describe("cabeçalhos de segurança do painel", () => {
  it("toda resposta traz transporte forçado, CSP de enquadramento e MIME não adivinhado", async () => {
    const grupos = (await nextConfig.headers?.()) ?? [];
    // Exclui `/chat/` (a janela do chat é embutida em site de cliente): ver `chat-cabecalhos.test.ts`.
    const doApp = grupos.find((grupo) => grupo.source === "/((?!chat/).*)");
    expect(doApp, "o grupo de cabeçalhos da aplicação desapareceu").toBeDefined();

    const porNome = new Map((doApp?.headers ?? []).map((h) => [h.key.toLowerCase(), h.value]));

    // O proxy na frente (Caddy do kit, Traefik, Cloudflare) não manda HSTS: quem responde é a origem.
    expect(porNome.get("strict-transport-security")).toMatch(/^max-age=\d{8,}/);
    // O domínio é do cliente e pode ser o apex: includeSubDomains forçaria HTTPS em subdomínios que o app não conhece.
    expect(porNome.get("strict-transport-security")).not.toContain("includeSubDomains");
    const csp = porNome.get("content-security-policy") ?? "";
    expect(csp).toContain("frame-ancestors 'none'");
    // object-src/base-uri não dependem de nonce: nenhuma tela embute <object>/<embed> e `base-uri`
    // já existia. Podem ir em ENFORCE sem risco de tela em branco.
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'self'");
    expect(csp).toContain("form-action 'self'");
    // Enforce de script-src/style-src fica FORA desta entrega: o Next injeta bootstrap inline e o
    // app abre WebSocket. Sem nonce e sem medição, uma política disso quebra a tela.
    expect(csp).not.toContain("script-src");
    expect(csp).not.toContain("style-src");
    expect(csp).not.toContain("default-src");

    // O que já existia não pode cair numa edição futura desta lista.
    expect(porNome.get("x-frame-options")).toBe("DENY");
    expect(porNome.get("x-content-type-options")).toBe("nosniff");
    expect(porNome.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    // microphone=(self) é o gravador de voz do composer: bloquear quebraria o PTT.
    expect(porNome.get("permissions-policy")).toContain("microphone=(self)");
  });

  it("script/style/conexão viajam em CSP Report-Only, que reporta e não bloqueia", async () => {
    const grupos = (await nextConfig.headers?.()) ?? [];
    const doApp = grupos.find((grupo) => grupo.source === "/((?!chat/).*)");
    const porNome = new Map((doApp?.headers ?? []).map((h) => [h.key.toLowerCase(), h.value]));

    const relatorio = porNome.get("content-security-policy-report-only") ?? "";
    expect(
      relatorio,
      "a CSP de observação sumiu: sem ela não há como medir o endurecimento",
    ).not.toBe("");
    // As quatro diretivas que ainda precisam de medição antes de virar ENFORCE.
    for (const diretiva of ["script-src", "style-src", "connect-src", "img-src"]) {
      expect(relatorio, `a diretiva ${diretiva} saiu do relatório`).toContain(diretiva);
    }
    // A política de observação é a ALVO, sem escapes: é ela que mede quanto inline/host o app usa.
    expect(relatorio).not.toContain("unsafe-inline");
    expect(relatorio).not.toContain("unsafe-eval");
    // Enquadramento não se duplica: quem manda é o ENFORCE, e um relatório de frame-ancestors
    // só encheria o console com o iframe do /chat que a rota libera por conexão.
    expect(relatorio).not.toContain("frame-ancestors");
    // Report-Only não é cabeçalho de bloqueio: o enforce segue com a política curta.
    expect(relatorio).not.toContain("default-src 'none'");
  });

  it("o painel comercial na TV (/painel/<chave>) fica fora de busca e não manda referrer", async () => {
    const grupos = (await nextConfig.headers?.()) ?? [];
    const iGeral = grupos.findIndex((grupo) => grupo.source === "/((?!chat/).*)");
    const iPainel = grupos.findIndex((grupo) => grupo.source === "/painel/:path*");
    expect(iPainel, "o grupo de cabeçalhos do painel público desapareceu").toBeGreaterThanOrEqual(0);
    // Mesma chave de cabeçalho nos dois grupos: vale a ÚLTIMA regra que casa.
    expect(iPainel).toBeGreaterThan(iGeral);
    const porNome = new Map((grupos[iPainel]?.headers ?? []).map((h) => [h.key.toLowerCase(), h.value]));
    expect(porNome.get("x-robots-tag")).toBe("noindex, nofollow");
    expect(porNome.get("referrer-policy")).toBe("no-referrer");
    // O enquadramento segue negado pelo grupo geral, que também casa `/painel/…`.
    expect(new RegExp(`^${grupos[iGeral]!.source}$`).test("/painel/pnl_x")).toBe(true);
  });

  it("o service worker continua fora do cache", async () => {
    const grupos = (await nextConfig.headers?.()) ?? [];
    const doWorker = grupos.find((grupo) => grupo.source === "/notify-sw.js");
    const porNome = new Map((doWorker?.headers ?? []).map((h) => [h.key.toLowerCase(), h.value]));
    expect(porNome.get("cache-control")).toBe("no-cache");
  });
});
