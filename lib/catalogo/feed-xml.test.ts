import { describe, expect, it } from "vitest";

import { lerFeedXml } from "@/lib/catalogo/feed-xml";

/** A leitura do feed XML custa o tamanho do texto, qualquer que seja a forma dele. */
describe("lerFeedXml: custo", () => {
  it("lê o feed em tempo linear no tamanho do texto", () => {
    const n = 170_000; // ~1 MB por caso
    const casos = [
      `<rss><channel>${"<item>".repeat(n)}</channel></rss>`,
      `<rss><channel><item>${"<a>".repeat(n)}</item></channel></rss>`,
      `<rss><channel><item>${Array.from({ length: n / 2 }, (_, i) => `<t${i}>`).join("")}</item></channel></rss>`,
      `<rss><channel><item><g:id>${"<![CDATA[".repeat(n / 2)}</g:id></item></channel></rss>`,
      `<rss><channel>${"<item ".repeat(n)}></channel></rss>`,
    ];
    for (const conteudo of casos) {
      const inicio = performance.now();
      lerFeedXml(conteudo);
      expect(performance.now() - inicio).toBeLessThan(1_500);
    }
  }, 120_000);
});
