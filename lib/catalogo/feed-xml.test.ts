import { describe, expect, it } from "vitest";

import { lerFeedXml } from "@/lib/catalogo/feed-xml";

describe("lerFeedXml: document boundary", () => {
  it("accepts a complete catalog with processing instructions and a trailing comment", () => {
    const xml = `<?xml version="1.0"?><?xml-stylesheet href="catalog.xsl"?>
      <catalog><item><title><![CDATA[Product with literal <? and </catalog> text]]></title></item></catalog >
      <!-- Generated catalog --><?generated batch="1"?>`;

    expect(lerFeedXml(xml)).toEqual({
      ok: true,
      registros: [{ title: "Product with literal <? and </catalog> text" }],
    });
  });

  it("rejects an Atom feed that ends after a complete entry", () => {
    const xml = `<feed><entry><id>SKU-1</id><title>Product 1</title></entry>`;

    expect(lerFeedXml(xml)).toMatchObject({ ok: false });
  });

  it("rejects a feed cut inside CDATA even when the last characters look like a closing root", () => {
    const xml = `<feed><entry><id>SKU-1</id></entry><entry><title><![CDATA[About </feed>`;

    expect(lerFeedXml(xml)).toMatchObject({ ok: false });
  });
});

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
