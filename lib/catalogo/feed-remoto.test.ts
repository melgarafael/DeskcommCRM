import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * A BUSCA DO FEED passa pela guarda de saída do webhook (`assertSafeOutboundUrl`
 * + `assertDestinoResolvidoSeguro`) ANTES de cada requisição — inclusive a de
 * cada salto de redirecionamento, que é onde o endereço interno chega depois de
 * a primeira URL ter passado. O DNS é substituído: o que se mede aqui é a ORDEM
 * (guarda antes do `fetch`), não a resolução.
 */
const { ENDERECOS } = vi.hoisted(() => ({ ENDERECOS: [{ address: "93.184.216.34", family: 4 }] }));
vi.mock("@/lib/automation/outbound-ip", () => ({
  assertDestinoResolvidoSeguro: vi.fn(async (host: string) => {
    if (host === "interno.example") throw new Error("unsafe_url:private_ip");
    return ENDERECOS;
  }),
}));
/** A conexão no endereço conferido; a original é medida em `saida-conecta-no-endereco-conferido.test.ts`. */
const saida = vi.hoisted(() => vi.fn());
vi.mock("@/lib/automation/outbound-fetch", () => ({ fetchNoEnderecoConferido: saida }));

import { buscarFeedDaUrl } from "@/lib/catalogo/feed-remoto";

afterEach(() => saida.mockReset());

describe("buscarFeedDaUrl — a guarda de saída", () => {
  it("endereço de metadados da nuvem é recusado sem nenhuma requisição", async () => {
    const r = await buscarFeedDaUrl("http://169.254.169.254/latest/meta-data/");

    expect(r.ok).toBe(false);
    expect(saida).not.toHaveBeenCalled();
  });

  it("hostname público que resolve para dentro é recusado sem requisição", async () => {
    const r = await buscarFeedDaUrl("https://interno.example/feed.json");

    expect(r.ok).toBe(false);
    expect(saida).not.toHaveBeenCalled();
  });

  it("redirecionamento para endereço interno é recusado ANTES do segundo fetch", async () => {
    saida.mockImplementation(async () => new Response(null, { status: 302, headers: { location: "https://interno.example/x" } }));

    const r = await buscarFeedDaUrl("https://revenda.example/feed.json");

    expect(r.ok).toBe(false);
    expect(saida).toHaveBeenCalledTimes(1);
  });

  it("controle: feed público e pequeno é lido", async () => {
    saida.mockImplementation(async () => new Response('[{"id":"SKU-1"}]', { status: 200 }));

    const r = await buscarFeedDaUrl("https://revenda.example/feed.json");

    expect(r).toEqual({ ok: true, texto: '[{"id":"SKU-1"}]' });
    // A conexão recebe os endereços que a guarda julgou.
    expect(saida.mock.calls[0]![2]).toBe(ENDERECOS);
  });

  it("feed XML (Google Merchant / Yampi) é aceito, mas página HTML continua recusada", async () => {
    const xml = '<?xml version="1.0"?><rss><channel><item><g:id>1</g:id></item></channel></rss>';
    saida.mockImplementation(async () => new Response(xml, { status: 200 }));

    const okXml = await buscarFeedDaUrl("https://revenda.example/merchant.xml");
    expect(okXml).toEqual({ ok: true, texto: xml });

    saida.mockImplementation(async () => new Response("<!DOCTYPE html><html><body>500</body></html>", { status: 200 }));

    const erroHtml = await buscarFeedDaUrl("https://revenda.example/merchant.xml");
    expect(erroHtml).toEqual({ ok: false, motivo: "a origem respondeu uma página HTML, não um feed" });
  });
});
