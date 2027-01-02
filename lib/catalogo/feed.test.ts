import { describe, expect, it } from "vitest";

import { nomeDaFotoDoFeed } from "@/lib/catalogo/foto-do-feed";
import {
  MINIMO_PARA_O_TETO,
  type ProdutoDoCatalogo,
  planejarFeed,
  resumoDoPlano,
} from "@/lib/catalogo/feed";

/**
 * O FEED DA REVENDA VIRA PLANO DE RODADA — sem banco, sem rede, sem tela.
 *
 * ─── O que este arquivo existe para impedir ─────────────────────────────────
 *
 * O catálogo é o que o agente de IA responde ao cliente. Duas coisas dão errado
 * em silêncio quando a sincronização é feita "na mão" a cada rodada:
 *
 *  - o MESMO produto entra duas vezes (id externo repetido no feed, ou casamento
 *    por nome) e o agente passa a ter dois preços para o mesmo item;
 *  - o item que saiu do estoque CONTINUA ativo, e o agente vende o que a loja
 *    não tem mais.
 *
 * Por isso o id externo é a CHAVE, e o que sumiu do feed é DESATIVADO — nunca
 * apagado: histórico de conversa e proposta apontam para a linha do produto.
 *
 * ─── Por que o teste é puro ─────────────────────────────────────────────────
 *
 * A regra é comparação de valores (preço em centavos, fotos na ordem). Ela não
 * depende de PostgREST para ser verdadeira, e um teste que precisasse de banco
 * não rodaria em todo `pnpm test`. Quem prova a escrita é a rota, com cliente
 * de mentira (`app/api/v1/products/feed/route.test.ts`).
 */

const FOTOS = [
  "https://cdn.revenda.example/fone-1.jpg",
  "https://cdn.revenda.example/fone-2.jpg",
];

const existente = (over: Partial<ProdutoDoCatalogo> = {}): ProdutoDoCatalogo => ({
  id: "p-existente",
  id_externo: "SKU-1",
  nome: "Fone Bluetooth",
  descricao: "Fone de ouvido sem fio",
  preco_cents: 100_000,
  fotos: null,
  quantidade: 0,
  controla_estoque: true,
  ativo: true,
  ...over,
});

const feedDe = (itens: unknown[]): string => JSON.stringify(itens);

describe("planejarFeed: o plano da rodada", () => {
  it("rejects fractional cents in JSON numbers while preserving formatted text prices", () => {
    const resultado = planejarFeed({
      conteudo: feedDe([
        { id: "SKU-1", nome: "Fone Bluetooth", price: 19.999 },
        { id: "SKU-2", nome: "Cabo", price: 0.0001 },
        { id: "SKU-3", nome: "Amostra", price: 0 },
        { id: "SKU-4", nome: "Etiqueta", price: 0.29 },
        { id: "SKU-5", nome: "Carregador", price: 39.9 },
        { id: "SKU-6", nome: "Notebook", price: "19.999" },
      ]),
      formato: "json",
      existentes: [existente()],
    });

    expect(resultado.ok).toBe(true);
    if (!resultado.ok) return;
    expect(resultado.plano.atualizar).toEqual([]);
    expect(resultado.plano.desativar).toEqual([]);
    expect(resultado.plano.errosPorItem.map((erro) => erro.referencia)).toEqual(["SKU-1", "SKU-2"]);
    expect(resultado.plano.criar.map((produto) => produto.preco_cents)).toEqual([
      0, 29, 3990, 1_999_900,
    ]);
  });

  it.each(["preco_cents", "preco em centavos"])("preserves minor units supplied in %s", (chave) => {
    const conteudo = feedDe([
      { id: "SKU-1", nome: "Fone Bluetooth", [chave]: 8990 },
      { id: "SKU-2", nome: "Carregador turbo", [chave]: "2500" },
      { id: "SKU-3", nome: "Cabo", preco: "25,00" },
      { id: "SKU-4", nome: "Amostra", [chave]: 0 },
    ]);
    const opcoes = { conteudo, formato: "json" as const };
    const resultado = planejarFeed({ ...opcoes, existentes: [existente({ preco_cents: 899_000 })] });

    expect(resultado.ok).toBe(true);
    if (!resultado.ok) return;
    expect(resultado.plano.atualizar[0]?.campos.preco_cents).toBe(8990);
    expect(resultado.plano.criar.map((produto) => produto.preco_cents)).toEqual([2500, 2500, 0]);

    const repetida = planejarFeed({ ...opcoes, existentes: [existente({ preco_cents: 8990 })] });
    expect(repetida.ok && repetida.plano.atualizar).toEqual([]);
  });

  it("preserves explicit cent units when mapping the CSV price column", () => {
    const resultado = planejarFeed({
      conteudo: "id;nome;preco_cents;preco\nSKU-1;Fone Bluetooth;8990;999,00",
      formato: "csv",
      mapeamento: { preco: "preco_cents" },
      existentes: [],
    });

    expect(resultado.ok && resultado.plano.criar[0]?.preco_cents).toBe(8990);
  });

  it.each(["89,90", -1, "9007199254740992"])("rejects an invalid cent amount (%s) without deactivating the item", (valor) => {
    const resultado = planejarFeed({
      conteudo: feedDe([{ id: "SKU-1", nome: "Fone Bluetooth", preco_cents: valor }]),
      formato: "json",
      existentes: [existente()],
    });

    expect(resultado.ok).toBe(true);
    if (!resultado.ok) return;
    expect(resultado.plano.errosPorItem[0]?.motivo).toContain("centavos");
    expect(resultado.plano.atualizar).toEqual([]);
    expect(resultado.plano.desativar).toEqual([]);
  });

  it("cria o novo, atualiza o que mudou e desativa o que saiu do feed", () => {
    const feed = feedDe([
      // Já existe, com preço novo.
      { id: "SKU-1", nome: "Fone Bluetooth", preco: "1.200,00", descricao: "Fone de ouvido sem fio" },
      // Não existe ainda.
      { id: "SKU-2", nome: "Carregador turbo", preco: 89.9 },
    ]);

    const resultado = planejarFeed({
      conteudo: feed,
      formato: "json",
      existentes: [
        existente(),
        // Sumiu do feed: continua na tabela, mas desativado.
        existente({ id: "p-sumiu", id_externo: "SKU-9", nome: "Capa antiga" }),
      ],
    });

    expect(resultado.ok).toBe(true);
    if (!resultado.ok) return;

    expect(resumoDoPlano(resultado.plano)).toMatchObject({
      criar: 1,
      atualizar: 1,
      desativar: 1,
      inalterados: 0,
      erros: 0,
    });
    expect(resultado.plano.criar[0]).toMatchObject({ id_externo: "SKU-2", preco_cents: 8_990 });
    expect(resultado.plano.atualizar[0]).toMatchObject({ id: "p-existente", id_externo: "SKU-1" });
    expect(resultado.plano.atualizar[0]!.campos.preco_cents).toBe(120_000);
    // Desativar carrega o ID da LINHA — não há DELETE em lugar nenhum do plano.
    expect(resultado.plano.desativar[0]).toMatchObject({ id: "p-sumiu", id_externo: "SKU-9" });
  });

  it("rodar de novo com o MESMO feed não cria, não atualiza e não desativa nada", () => {
    const feed = feedDe([
      { id: "SKU-1", nome: "Fone Bluetooth", preco: "1.200,00", descricao: "Fone de ouvido sem fio" },
      { id: "SKU-2", nome: "Carregador turbo", preco: 89.9 },
    ]);

    // O estado DEPOIS da rodada anterior: o preço já é o do feed, o novo já
    // existe e o que saiu já está desativado.
    const resultado = planejarFeed({
      conteudo: feed,
      formato: "json",
      existentes: [
        existente({ preco_cents: 120_000 }),
        existente({ id: "p-novo", id_externo: "SKU-2", nome: "Carregador turbo", preco_cents: 8_990 }),
        existente({ id: "p-sumiu", id_externo: "SKU-9", nome: "Capa antiga", ativo: false }),
      ],
    });

    expect(resultado.ok).toBe(true);
    if (!resultado.ok) return;

    expect(resumoDoPlano(resultado.plano)).toMatchObject({
      criar: 0,
      atualizar: 0,
      desativar: 0,
      erros: 0,
    });
  });

  it("id externo repetido no feed: um entra, o outro vira erro — não duplica", () => {
    const resultado = planejarFeed({
      conteudo: feedDe([
        { id: "SKU-7", nome: "Película", preco: 19.9 },
        { id: "sku-7 ", nome: "Película (repetida)", preco: 29.9 },
      ]),
      formato: "json",
      existentes: [],
    });

    expect(resultado.ok).toBe(true);
    if (!resultado.ok) return;

    expect(resultado.plano.criar).toHaveLength(1);
    expect(resultado.plano.criar[0]).toMatchObject({ id_externo: "SKU-7", preco_cents: 1_990 });
    expect(resultado.plano.errosPorItem).toHaveLength(1);
    expect(resultado.plano.errosPorItem[0]!.motivo).toContain("repetido");
  });

  it("item sem id externo vira erro e a rodada NÃO aborta", () => {
    const resultado = planejarFeed({
      conteudo: feedDe([
        { nome: "Item sem código", preco: 10 },
        { id: "SKU-3", nome: "Cabo USB-C", preco: 25 },
      ]),
      formato: "json",
      existentes: [],
    });

    expect(resultado.ok).toBe(true);
    if (!resultado.ok) return;

    expect(resultado.plano.criar).toHaveLength(1);
    expect(resultado.plano.criar[0]!.id_externo).toBe("SKU-3");
    expect(resultado.plano.errosPorItem).toHaveLength(1);
    expect(resultado.plano.errosPorItem[0]!.motivo).toContain("id externo");
  });

  it("o produto que deu erro no feed NÃO é desativado — ele ainda está no feed", () => {
    const resultado = planejarFeed({
      conteudo: feedDe([{ id: "SKU-1", nome: "Fone Bluetooth", preco: "incompreensível" }]),
      formato: "json",
      existentes: [existente()],
    });

    expect(resultado.ok).toBe(true);
    if (!resultado.ok) return;

    expect(resultado.plano.errosPorItem).toHaveLength(1);
    expect(resultado.plano.desativar).toHaveLength(0);
  });

  it("compara as fotos NA ORDEM e preço em centavos", () => {
    const feed = feedDe([{ id: "SKU-1", nome: "Fone Bluetooth", preco: "1.000,00", fotos: FOTOS }]);

    // O banco guarda CAMINHOS, não URLs: o que a rodada anterior gravou (#5604).
    const CAMINHOS = FOTOS.map((url) => `org/p-existente/${nomeDaFotoDoFeed(url)}.jpg`);
    const igual = planejarFeed({
      conteudo: feed,
      formato: "json",
      existentes: [existente({ fotos: CAMINHOS })],
    });
    expect(igual.ok && igual.plano.atualizar).toHaveLength(0);

    const invertida = planejarFeed({
      conteudo: feed,
      formato: "json",
      existentes: [existente({ fotos: [...CAMINHOS].reverse() })],
    });
    expect(invertida.ok && invertida.plano.atualizar).toHaveLength(1);
    expect(invertida.ok && invertida.plano.atualizar[0]!.mudou).toContain("fotos");
  });

  it("feed sem a coluna de foto não apaga a foto que a tela gravou", () => {
    const resultado = planejarFeed({
      conteudo: feedDe([{ id: "SKU-1", nome: "Fone Bluetooth", preco: "1.000,00" }]),
      formato: "json",
      existentes: [existente({ fotos: FOTOS })],
    });

    expect(resultado.ok).toBe(true);
    if (!resultado.ok) return;
    expect(resultado.plano.atualizar).toHaveLength(0);
    expect(resultado.plano.inalterados).toBe(1);
  });

  it("le CSV com o mapeamento de colunas", () => {
    const csv = [
      "codigo;nome;preco;fotos",
      "SKU-2;Carregador turbo;89,90;",
      "SKU-1;Fone Bluetooth;1.000,00;",
    ].join("\n");

    const resultado = planejarFeed({ conteudo: csv, formato: "csv", existentes: [existente()] });

    expect(resultado.ok).toBe(true);
    if (!resultado.ok) return;
    expect(resumoDoPlano(resultado.plano)).toMatchObject({ criar: 1, atualizar: 0, inalterados: 1 });
  });

  it("accepts a multiline CSV field with escaped quotes and no trailing newline", () => {
    const conteudo = 'id;nome;preco;descricao\r\nA;TV 32";100;"Black; silver\r\nModel ""HD"""';
    const resultado = planejarFeed({ conteudo, formato: "csv", existentes: [] });

    expect(resultado.ok && resultado.plano.criar).toMatchObject([
      { nome: 'TV 32"', descricao: 'Black; silver Model "HD"' },
    ]);
  });

  it("feed ilegível é recusa inteira, não catálogo vazio", () => {
    const resultado = planejarFeed({ conteudo: "{isto não é json", formato: "json", existentes: [] });

    expect(resultado.ok).toBe(false);
    if (resultado.ok) return;
    expect(resultado.motivo).toContain("JSON");
  });

  it("o mesmo preço escrito de outro jeito é o MESMO preço", () => {
    const resultado = planejarFeed({
      conteudo: feedDe([{ id: "SKU-1", nome: "Fone Bluetooth", preco: "R$ 1.000,00" }]),
      formato: "json",
      existentes: [existente()],
    });

    expect(resultado.ok).toBe(true);
    if (!resultado.ok) return;
    expect(resultado.plano.atualizar).toHaveLength(0);
  });

  /**
   * A TRAVA (parecer da triagem de 10/11): `[]` é JSON válido, e sem trava a
   * rodada automática desativava o catálogo inteiro — o agente passava a dizer
   * "não temos" para tudo, sem ninguém ter clicado em nada.
   */
  it("feed válido e VAZIO não desativa nada", () => {
    const resultado = planejarFeed({
      conteudo: "[]",
      formato: "json",
      existentes: [existente(), existente({ id: "p-2", id_externo: "SKU-2", nome: "Cabo" })],
    });

    expect(resultado.ok).toBe(true);
    if (!resultado.ok) return;
    expect(resultado.plano.desativar).toHaveLength(0);
    expect(resultado.plano.recusa).toContain("nenhum produto foi desativado");
  });

  it("feed em que NENHUMA linha é reconhecível (coluna de id renomeada) também não desativa nada", () => {
    const resultado = planejarFeed({
      conteudo: feedDe([{ codigo_novo: "SKU-1", nome: "Fone", preco: 10 }]),
      formato: "json",
      existentes: [existente()],
    });

    expect(resultado.ok).toBe(true);
    if (!resultado.ok) return;
    expect(resultado.plano.desativar).toHaveLength(0);
  });

  it("controle: com UM item reconhecível, o que sumiu continua sendo desativado", () => {
    const resultado = planejarFeed({
      conteudo: feedDe([{ id: "SKU-1", nome: "Fone Bluetooth", preco: "1.000,00" }]),
      formato: "json",
      existentes: [existente(), existente({ id: "p-sumiu", id_externo: "SKU-9", nome: "Capa antiga" })],
    });

    expect(resultado.ok).toBe(true);
    if (!resultado.ok) return;
    expect(resultado.plano.desativar.map((p) => p.id)).toEqual(["p-sumiu"]);
  });

  /** O TETO PROPORCIONAL: mais da metade dos ativos da fonte fora do feed = feed quebrado. */
  const catalogo = (n: number) =>
    Array.from({ length: n }, (_, i) => existente({ id: `p-${i}`, id_externo: `SKU-${i}`, nome: `Item ${i}` }));
  const feedCom = (n: number) => feedDe(Array.from({ length: n }, (_, i) => ({ id: `SKU-${i}`, nome: `Item ${i}`, preco: "1.000,00" })));

  it("feed que desativaria MAIS da metade (6 de 10) é recusado inteiro e não desativa nada", () => {
    expect(MINIMO_PARA_O_TETO).toBe(10);
    const resultado = planejarFeed({ conteudo: feedCom(4), formato: "json", existentes: catalogo(10) });

    expect(resultado.ok).toBe(true);
    if (!resultado.ok) return;
    expect(resultado.plano.desativar).toHaveLength(0);
    expect(resultado.plano.recusa).toContain("6 de 10");
  });

  it("controle: EXATAMENTE a metade (5 de 10) ainda desativa", () => {
    const resultado = planejarFeed({ conteudo: feedCom(5), formato: "json", existentes: catalogo(10) });

    expect(resultado.ok && resultado.plano.recusa).toBe(null);
    expect(resultado.ok && resultado.plano.desativar).toHaveLength(5);
  });

  it("abaixo do mínimo (3 de 4 ativos) a regra não vale: desativa", () => {
    const resultado = planejarFeed({ conteudo: feedCom(1), formato: "json", existentes: catalogo(4) });

    expect(resultado.ok && resultado.plano.recusa).toBe(null);
    expect(resultado.ok && resultado.plano.desativar).toHaveLength(3);
  });
});

describe("planejarFeed: XML padrão Google Merchant / Yampi", () => {
  it("lê RSS 2.0 com CDATA, preço em BRL, sale_price e imagens adicionais", () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">
  <channel>
    <title>Loja Exemplo</title>
    <link>https://loja.example</link>
    <description>Feed Google Shopping</description>
    <item>
      <g:id>CARTAO-300G</g:id>
      <g:title><![CDATA[Cartão de Visita Couchê 300g & Verniz]]></g:title>
      <g:description><![CDATA[Impressão 4x4 com laminação fosca]]></g:description>
      <g:price>149.90 BRL</g:price>
      <g:sale_price>119.90 BRL</g:sale_price>
      <g:image_link>https://cdn.loja.example/capa.jpg</g:image_link>
      <g:additional_image_link>https://cdn.loja.example/detalhe-1.jpg</g:additional_image_link>
      <g:additional_image_link>https://cdn.loja.example/detalhe-2.jpg</g:additional_image_link>
      <g:availability>in stock</g:availability>
    </item>
    <item>
      <g:id>BANNER-90</g:id>
      <g:title>Banner Lona 90x120</g:title>
      <g:price>89,90 BRL</g:price>
      <g:image_link>https://cdn.loja.example/banner.jpg</g:image_link>
    </item>
  </channel>
</rss>`;

    const resultado = planejarFeed({ conteudo: xml, formato: "xml", moeda: "BRL", existentes: [] });

    expect(resultado.ok).toBe(true);
    if (!resultado.ok) return;
    expect(resultado.plano.errosPorItem).toEqual([]);
    expect(resultado.plano.criar).toEqual([
      {
        id_externo: "CARTAO-300G",
        codigo: "CARTAO-300G",
        nome: "Cartão de Visita Couchê 300g & Verniz",
        descricao: "Impressão 4x4 com laminação fosca",
        preco_cents: 11_990,
        fotos: [
          "https://cdn.loja.example/capa.jpg",
          "https://cdn.loja.example/detalhe-1.jpg",
          "https://cdn.loja.example/detalhe-2.jpg",
        ],
        quantidade: null,
      },
      {
        id_externo: "BANNER-90",
        codigo: "BANNER-90",
        nome: "Banner Lona 90x120",
        descricao: null,
        preco_cents: 8_990,
        fotos: ["https://cdn.loja.example/banner.jpg"],
        quantidade: null,
      },
    ]);
  });

  it("lê Atom (<entry>) e decodifica entidades padrão", () => {
    const atom = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:g="http://base.google.com/ns/1.0">
  <title>Feed Atom</title>
  <entry>
    <g:id>ATOM-1</g:id>
    <g:title>Caneca &amp; Pires</g:title>
    <g:price>45.00 BRL</g:price>
  </entry>
</feed>`;

    const resultado = planejarFeed({ conteudo: atom, formato: "xml", moeda: "BRL", existentes: [] });

    expect(resultado.ok).toBe(true);
    if (!resultado.ok) return;
    expect(resultado.plano.criar).toHaveLength(1);
    expect(resultado.plano.criar[0]).toMatchObject({
      id_externo: "ATOM-1",
      nome: "Caneca & Pires",
      preco_cents: 4_500,
    });
  });

  it("recusa XML com DOCTYPE/ENTITY (XXE) e página HTML", () => {
    const xxe = `<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe "bar">]><rss><channel><item><g:id>1</g:id></item></channel></rss>`;
    const html = `<!DOCTYPE html><html><body>Erro 502</body></html>`;

    expect(planejarFeed({ conteudo: xxe, formato: "xml", moeda: "BRL", existentes: [] }).ok).toBe(false);
    expect(planejarFeed({ conteudo: html, formato: "xml", moeda: "BRL", existentes: [] }).ok).toBe(false);
  });

  it("recusa preço com texto arbitrário mesmo quando aceita moeda ISO", () => {
    const xml = `<rss><channel><item><g:id>1</g:id><g:title>Item</g:title><g:price>100.00 promo</g:price></item></channel></rss>`;

    const resultado = planejarFeed({ conteudo: xml, formato: "xml", moeda: "BRL", existentes: [] });

    expect(resultado.ok).toBe(true);
    if (!resultado.ok) return;
    expect(resultado.plano.criar).toHaveLength(0);
    expect(resultado.plano.errosPorItem).toHaveLength(1);
  });

  const itemComPromocao = (janela: string) =>
    `<rss><channel><item><g:id>P-1</g:id><g:title>Item</g:title><g:price>149.90 BRL</g:price>` +
    `<g:sale_price>119.90 BRL</g:sale_price>${janela}</item></channel></rss>`;
  const precoCom = (conteudo: string, agora = new Date("2026-12-07T12:00:00Z")) => {
    const resultado = planejarFeed({ conteudo, formato: "xml", moeda: "BRL", agora, existentes: [] });
    return resultado.ok ? resultado.plano.criar[0]?.preco_cents : undefined;
  };

  it("sale_price vale dentro da janela de sale_price_effective_date, e fora dela vale o price", () => {
    const janela = "<g:sale_price_effective_date>2026-12-01T00:00-0300/2026-12-31T23:59-0300</g:sale_price_effective_date>";
    expect(precoCom(itemComPromocao(janela))).toBe(11_990);
    expect(precoCom(itemComPromocao(janela), new Date("2027-01-02T12:00:00Z"))).toBe(14_990);
    expect(precoCom(itemComPromocao("<g:sale_price_effective_date>ontem</g:sale_price_effective_date>"))).toBe(14_990);
    expect(precoCom(itemComPromocao(""))).toBe(11_990);
  });

  it("sale_price NÃO vale em feed JSON/CSV: a coluna que já existia não troca o preço na atualização", () => {
    const json = JSON.stringify([{ id: "P-1", nome: "Item", preco: "149,90", sale_price: "119,90" }]);
    const csv = "id;nome;preco;sale_price\nP-1;Item;149,90;119,90";
    for (const [conteudo, formato] of [[json, "json"], [csv, "csv"]] as const) {
      const resultado = planejarFeed({ conteudo, formato, moeda: "BRL", existentes: [] });
      expect(resultado.ok && resultado.plano.criar[0]?.preco_cents).toBe(14_990);
    }
  });

  it("preço com sigla só vale na moeda da organização", () => {
    const xml = `<rss><channel><item><g:id>1</g:id><g:title>Item</g:title><g:price>29.90 USD</g:price></item></channel></rss>`;
    const resultado = planejarFeed({ conteudo: xml, formato: "xml", moeda: "BRL", existentes: [] });

    expect(resultado.ok && resultado.plano.criar).toEqual([]);
    expect(resultado.ok && resultado.plano.errosPorItem).toHaveLength(1);
    expect(precoCom(xml.replace("USD", "brl"))).toBe(2_990);
  });
});
