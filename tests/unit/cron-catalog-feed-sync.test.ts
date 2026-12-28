import { createClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as PisoOcioso from "@/lib/cron/piso-ocioso";

/**
 * O CRON `catalog-feed-sync` — o portão vem ANTES de qualquer leitura.
 *
 * ─── O defeito que este arquivo existe para impedir ─────────────────────────
 *
 * Instalação sem revenda com feed é o caso NORMAL: a maioria não tem fonte
 * nenhuma. Uma batida a cada 2 h que só descobre isso DEPOIS de consultar o
 * PostgREST é exatamente o custo que o #3731 mediu (piso ocioso): requisição
 * vazia, cota do Supabase consumida, nada feito.
 *
 * A ordem é o que se cobra aqui, e não só "o portão foi chamado": um `if` que
 * rodasse depois da leitura economizaria zero. O registro de ordem é feito pelo
 * PRÓPRIO mock do portão e pelo cliente falso — quem chegar primeiro escreve
 * primeiro.
 */

const ORG_ID = "22222222-2222-4222-8222-222222222222";

const estado = vi.hoisted(() => ({
  /** Toda ida ao banco, na ordem em que aconteceu. */
  ordem: [] as string[],
  escritas: [] as { tabela: string; tipo: string; valor: unknown }[],
  fontes: [] as unknown[],
  produtos: [] as unknown[],
  portaoOcioso: true,
  /** A chave `catalogo_por_feed` da instalação. */
  moduloLigado: true,
  /** As empresas com linha `desligado` em `organization_modules` (#4871). */
  empresasDesligadas: [] as string[],
  /** A leitura da camada por empresa falhou: falha fechada, ninguém processado. */
  leituraDaEmpresaFalhou: false,
}));

function cadeia(tabela: string) {
  const passo: Record<string, unknown> = {};
  let depois: string | undefined;
  const registrar = (tipo: string) => (valor?: unknown) => {
    if (tipo === "insert" || tipo === "update" || tipo === "delete" || tipo === "upsert") {
      estado.escritas.push({ tabela, tipo, valor });
    }
    if (tabela === "catalog_feed_sources" && tipo === "select") estado.ordem.push("leitura:fontes");
    return passo;
  };
  for (const verbo of ["select", "insert", "update", "delete", "upsert", "order", "in", "is", "not", "neq", "limit"]) {
    passo[verbo] = registrar(verbo);
  }
  passo.eq = () => passo;
  passo.match = () => passo;
  passo.lte = () => passo;
  passo.gt = (_coluna: string, valor: string) => {
    depois = valor;
    return passo;
  };
  passo.single = async () => ({ data: null, error: null });
  passo.maybeSingle = async () => ({
    data: tabela === "catalog_feed_sources" ? estado.fontes[0] : null,
    error: null,
  });
  passo.then = (resolve: (v: unknown) => unknown) => {
    if (tabela === "catalog_feed_sources") return Promise.resolve({ data: estado.fontes, error: null }).then(resolve);
    // A régua da organização operante lê `organizations` numa rodada com fonte:
    // nenhuma org parada neste duplo, e a lista vazia é o que ela devolve.
    if (tabela === "organizations") return Promise.resolve({ data: [], error: null }).then(resolve);
    const produtos = estado.produtos as { id: string }[];
    const pagina = produtos.filter((p) => !depois || p.id > depois)
      .sort((a, b) => a.id.localeCompare(b.id))
      .slice(0, 1000);
    return Promise.resolve({ data: pagina, error: null }).then(resolve);
  };
  return passo;
}

const clienteFalso = { from: (tabela: string) => cadeia(tabela) };

vi.mock("@/lib/auth/cron-auth", () => ({ autorizaCron: () => true }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => clienteFalso }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/catalogo/moeda-da-org", () => ({ moedaDaOrganizacao: vi.fn(async () => "BRL") }));
vi.mock("@/lib/catalogo/feed-remoto", () => ({ buscarFeedDaUrl: vi.fn() }));
vi.mock("@/lib/instalacao/modulos", () => ({
  // O TERCEIRO argumento é o que este arquivo passou a cobrar (#4871): sem ele,
  // a decisão é da instalação e a empresa que desligou continua sendo atendida.
  moduloLigado: vi.fn(
    async (_db: unknown, modulo: string, organizacaoId?: string | null) =>
      modulo === "catalogo_por_feed" &&
      estado.moduloLigado &&
      !(organizacaoId && estado.leituraDaEmpresaFalhou) &&
      !(organizacaoId && estado.empresasDesligadas.includes(organizacaoId)),
  ),
}));

/**
 * O portão REAL é substituído por um que REGISTRA a ordem — é o único jeito de
 * provar "antes de qualquer leitura": o portão de verdade consulta o pool `pg`,
 * não o PostgREST, e a ordem entre os dois não apareceria no cliente falso.
 */
vi.mock("@/lib/cron/piso-ocioso", async (importOriginal) => {
  const original = await importOriginal<typeof PisoOcioso>();
  return {
    ...original,
    recursoOcioso: vi.fn(async () => {
      estado.ordem.push("portao");
      return estado.portaoOcioso;
    }),
  };
});

import { buscarFeedDaUrl } from "@/lib/catalogo/feed-remoto";

const pedido = () => new NextRequest("http://localhost/api/v1/cron/catalog-feed-sync", { method: "GET" });
const dadosDe = async (res: Response) => ((await res.json()) as { data: Record<string, unknown> }).data;

beforeEach(() => {
  vi.clearAllMocks();
  estado.ordem = [];
  estado.escritas = [];
  estado.fontes = [];
  estado.produtos = [];
  estado.portaoOcioso = true;
  estado.moduloLigado = true;
  estado.empresasDesligadas = [];
  estado.leituraDaEmpresaFalhou = false;
  PisoOcioso.esquecerRetrato();
});

afterEach(() => PisoOcioso.esquecerRetrato());

describe("GET /api/v1/cron/catalog-feed-sync — o portão", () => {
  it("recurso ocioso: sai cedo e NÃO faz leitura nenhuma no banco", async () => {
    estado.fontes = [];
    const { GET } = await import("@/app/api/v1/cron/catalog-feed-sync/route");

    const res = await GET(pedido());
    const dados = await dadosDe(res);

    expect(res.status).toBe(200);
    expect(dados.pulado).toBe("recurso_ocioso");
    // Zero ida ao banco — nem para descobrir que não há fonte.
    expect(estado.ordem).toEqual(["portao"]);
    expect(estado.escritas).toEqual([]);
  });

  it("recurso em uso: a primeira coisa que acontece é o portão, e a rodada RODA", async () => {
    estado.portaoOcioso = false;
    estado.fontes = [];
    const { GET } = await import("@/app/api/v1/cron/catalog-feed-sync/route");

    const res = await GET(pedido());
    const dados = await dadosDe(res);

    expect(res.status).toBe(200);
    expect(dados.pulado).toBeUndefined();
    expect(estado.ordem[0]).toBe("portao");
    expect(estado.ordem).toContain("leitura:fontes");
  });
});

describe("GET /api/v1/cron/catalog-feed-sync — a rodada", () => {
  it("updates an existing feed product beyond the PostgREST row cap", async () => {
    estado.portaoOcioso = false;
    estado.fontes = [{
      id: "fonte",
      organization_id: ORG_ID,
      url: "https://revenda.example/feed.json",
      formato: "json",
      mapeamento: {},
    }];
    const produtos = Array.from({ length: 1001 }, (_, i) => ({
      id: `p-${String(i).padStart(4, "0")}`,
      id_externo: `SKU-${i}`,
      nome: "Carregador",
      descricao: null,
      preco_cents: 1000,
      fotos: null,
      quantidade: 1,
      ativo: true,
    }));
    estado.produtos = produtos;
    vi.mocked(buscarFeedDaUrl).mockResolvedValue({
      ok: true,
      texto: JSON.stringify(produtos.map((p, i) => ({
        id: p.id_externo,
        nome: p.nome,
        preco: i === 1000 ? 12 : 10,
      }))),
    });
    const { GET } = await import("@/app/api/v1/cron/catalog-feed-sync/route");

    const res = await GET(pedido());

    expect(res.status).toBe(200);
    expect(await dadosDe(res)).toMatchObject({
      fontes: [{ criados: 0, atualizados: 1, desativados: 0, inalterados: 1000 }],
    });
    expect(estado.escritas.filter((e) => e.tabela === "catalog_products")).toEqual([
      { tabela: "catalog_products", tipo: "update", valor: { preco_cents: 1200 } },
    ]);
  });

  it("sincroniza a fonte ativa: cria, atualiza e desativa sem apagar", async () => {
    estado.portaoOcioso = false;
    estado.fontes = [
      {
        organization_id: ORG_ID,
        url: "https://revenda.example/feed.json",
        formato: "json",
        mapeamento: {},
      },
    ];
    estado.produtos = [
      {
        id: "p-1",
        id_externo: "SKU-1",
        nome: "Fone",
        descricao: null,
        preco_cents: 100_000,
        fotos: null,
        quantidade: 0,
        ativo: true,
      },
      {
        id: "p-9",
        id_externo: "SKU-9",
        nome: "Sumiu",
        descricao: null,
        preco_cents: 5_000,
        fotos: null,
        quantidade: 0,
        ativo: true,
      },
    ];
    vi.mocked(buscarFeedDaUrl).mockResolvedValue({
      ok: true,
      texto: JSON.stringify([
        { id: "SKU-1", nome: "Fone", preco: "1.200,00" },
        { id: "SKU-2", nome: "Carregador", preco: 89.9 },
      ]),
    });

    const { GET } = await import("@/app/api/v1/cron/catalog-feed-sync/route");
    const res = await GET(pedido());
    const dados = (await dadosDe(res)) as { fontes: { criados: number; atualizados: number; desativados: number }[] };

    expect(dados.fontes[0]).toMatchObject({ criados: 1, atualizados: 1, desativados: 1 });
    expect(estado.escritas.filter((e) => e.tipo === "delete")).toEqual([]);
    expect(estado.escritas.some((e) => e.tipo === "update" && (e.valor as { ativo?: boolean }).ativo === false)).toBe(true);
  });

  it("fonte XML (Google Merchant) é lida como XML na rodada automática, não como JSON", async () => {
    estado.portaoOcioso = false;
    estado.fontes = [
      { organization_id: ORG_ID, url: "https://revenda.example/feed.xml", formato: "xml", mapeamento: {} },
    ];
    vi.mocked(buscarFeedDaUrl).mockResolvedValue({
      ok: true,
      texto: `<?xml version="1.0"?><rss xmlns:g="http://base.google.com/ns/1.0"><channel>
        <item><g:id>SKU-1</g:id><g:title>Fone</g:title><g:price>149.90 BRL</g:price></item>
        <item><g:id>SKU-2</g:id><g:title>Carregador</g:title><g:price>89,90</g:price></item>
      </channel></rss>`,
    });

    const { GET } = await import("@/app/api/v1/cron/catalog-feed-sync/route");
    const dados = (await dadosDe(await GET(pedido()))) as { fontes: Record<string, unknown>[] };

    expect(dados.fontes[0]).toMatchObject({ criados: 2, erros: 0 });
    expect(dados.fontes[0]).not.toHaveProperty("falhou");
  });

  it.each([
    {
      formato: "xml",
      texto: `<rss xmlns:g="http://base.google.com/ns/1.0"><channel>
        <item><g:id>SKU-1</g:id><g:title>Product 1</g:title><g:price>10.00 BRL</g:price></item>
        <item><g:id>SKU-2`,
    },
    {
      formato: "csv",
      texto: 'id;nome;preco;descricao\nSKU-1;Product 1;10.00;"Box\nSKU-2;Product 2;19.90;Cable',
    },
  ])("keeps both products active when the $formato feed is incomplete", async ({ formato, texto }) => {
    estado.portaoOcioso = false;
    estado.fontes = [{
      id: "fonte",
      organization_id: ORG_ID,
      url: `https://revenda.example/feed.${formato}`,
      formato,
      mapeamento: {},
      falhas_seguidas: 0,
    }];
    estado.produtos = [1, 2].map((i) => ({
      id: `p-${i}`,
      id_externo: `SKU-${i}`,
      nome: `Product ${i}`,
      descricao: null,
      preco_cents: 1000,
      fotos: null,
      quantidade: null,
      ativo: true,
    }));
    vi.mocked(buscarFeedDaUrl).mockResolvedValue({ ok: true, texto });
    const { GET } = await import("@/app/api/v1/cron/catalog-feed-sync/route");

    const dados = await dadosDe(await GET(pedido()));

    expect(estado.escritas.filter((e) => e.tabela === "catalog_products")).toEqual([]);
    expect(dados).toMatchObject({ fontes: [{ desativados: 0, falhou: expect.any(String) }] });
    expect(estado.escritas).toContainEqual({
      tabela: "catalog_feed_sources",
      tipo: "update",
      valor: expect.objectContaining({ falhas_seguidas: 1, ultimo_erro: expect.any(String) }),
    });
  });

  it("fonte com defeito não desfaz as outras", async () => {
    estado.portaoOcioso = false;
    estado.fontes = [
      { organization_id: ORG_ID, url: "https://ruim.example/feed.json", formato: "json", mapeamento: {} },
      { organization_id: "33333333-3333-4333-8333-333333333333", url: "https://boa.example/feed.json", formato: "json", mapeamento: {} },
    ];
    vi.mocked(buscarFeedDaUrl).mockImplementation(async (url: string) => {
      if (url.includes("ruim")) return { ok: false, motivo: "a origem respondeu 500" };
      return { ok: true, texto: JSON.stringify([{ id: "SKU-2", nome: "Carregador", preco: 89.9 }]) };
    });

    const { GET } = await import("@/app/api/v1/cron/catalog-feed-sync/route");
    const res = await GET(pedido());
    const dados = (await dadosDe(res)) as { fontes: { falhou?: string; criados: number }[] };

    expect(dados.fontes).toHaveLength(2);
    expect(dados.fontes[0]!.falhou).toContain("500");
    expect(dados.fontes[1]).toMatchObject({ criados: 1 });
  });
});

/**
 * O MÓDULO DESLIGADO, no ponto de execução (doc 322, A).
 *
 * O caso que importa não é "instalação sem fonte" (o portão já cobre): é a
 * empresa que CADASTROU o feed e depois o dono do servidor desligou o módulo. A
 * fonte continua `ativo = true` na tabela, o portão do piso ocioso diz "em uso",
 * e a única coisa entre a batida e a internet é a chave conferida dentro de
 * `sincronizarFontes`. Por isso o teste chama a FUNÇÃO, e não só a rota.
 */
describe("catalog-feed-sync — módulo `catalogo_por_feed` desligado", () => {
  const fonteCadastrada = {
    id: "f-1",
    organization_id: ORG_ID,
    url: "https://revenda.example/feed.json",
    formato: "json",
    mapeamento: {},
    falhas_seguidas: 0,
  };

  it("sincronizarFontes NÃO lê fonte, NÃO busca URL e NÃO escreve — mesmo com fonte ativa cadastrada", async () => {
    estado.moduloLigado = false;
    estado.fontes = [fonteCadastrada];
    vi.mocked(buscarFeedDaUrl).mockResolvedValue({ ok: true, texto: "[]" });
    const { sincronizarFontes } = await import("@/app/api/v1/cron/catalog-feed-sync/route");

    const resultado = await sincronizarFontes(clienteFalso as never);

    expect(resultado).toBeNull();
    expect(estado.ordem).not.toContain("leitura:fontes");
    expect(vi.mocked(buscarFeedDaUrl)).not.toHaveBeenCalled();
    expect(estado.escritas).toEqual([]);
  });

  it("pela rota: responde `modulo_desligado` e nada sai para a internet", async () => {
    estado.moduloLigado = false;
    estado.portaoOcioso = false;
    estado.fontes = [fonteCadastrada];
    const { GET } = await import("@/app/api/v1/cron/catalog-feed-sync/route");

    const res = await GET(pedido());

    expect(res.status).toBe(200);
    expect((await dadosDe(res)).pulado).toBe("modulo_desligado");
    expect(vi.mocked(buscarFeedDaUrl)).not.toHaveBeenCalled();
    expect(estado.escritas).toEqual([]);
  });

  it("controle positivo: LIGADO, a mesma fonte é lida e o feed é buscado", async () => {
    estado.fontes = [fonteCadastrada];
    vi.mocked(buscarFeedDaUrl).mockResolvedValue({ ok: true, texto: JSON.stringify([{ id: "SKU-1", nome: "Fone", preco: 10 }]) });
    const { sincronizarFontes } = await import("@/app/api/v1/cron/catalog-feed-sync/route");

    const resultado = await sincronizarFontes(clienteFalso as never);

    expect(resultado).toHaveLength(1);
    expect(estado.ordem).toContain("leitura:fontes");
    expect(vi.mocked(buscarFeedDaUrl)).toHaveBeenCalledWith(fonteCadastrada.url);
  });
});

describe("catalog-feed-sync — falha repetida não fica muda", () => {
  const fonte = (falhas: number) => ({
    id: "f-1",
    organization_id: ORG_ID,
    url: "https://ruim.example/feed.json",
    formato: "json",
    mapeamento: {},
    falhas_seguidas: falhas,
  });

  it("a falha fica na fonte, com a conta e o motivo — e não abre aviso antes do limite", async () => {
    estado.fontes = [fonte(0)];
    vi.mocked(buscarFeedDaUrl).mockResolvedValue({ ok: false, motivo: "a origem respondeu 500" });
    const { sincronizarFontes } = await import("@/app/api/v1/cron/catalog-feed-sync/route");

    await sincronizarFontes(clienteFalso as never);

    const rastro = estado.escritas.find((e) => e.tabela === "catalog_feed_sources" && e.tipo === "update");
    expect(rastro?.valor).toMatchObject({ falhas_seguidas: 1, ultimo_erro: "a origem respondeu 500" });
    expect(estado.escritas.some((e) => e.tabela === "agent_inbox_items")).toBe(false);
  });

  it("a 3ª falha seguida abre UM aviso na Central, da organização da fonte", async () => {
    estado.fontes = [fonte(2)];
    vi.mocked(buscarFeedDaUrl).mockResolvedValue({ ok: false, motivo: "a origem respondeu 500" });
    const { sincronizarFontes, LIMITE_DE_FALHAS } = await import("@/app/api/v1/cron/catalog-feed-sync/route");
    expect(LIMITE_DE_FALHAS).toBe(3);

    await sincronizarFontes(clienteFalso as never);

    const avisos = estado.escritas.filter((e) => e.tabela === "agent_inbox_items" && e.tipo === "insert");
    expect(avisos).toHaveLength(1);
    expect(avisos[0]!.valor).toMatchObject({ organization_id: ORG_ID, kind: "other", ref_kind: "catalog_feed_source", ref_id: "f-1" });
  });

  it("a 4ª falha não abre outro aviso (um por sequência, não um por batida)", async () => {
    estado.fontes = [fonte(3)];
    vi.mocked(buscarFeedDaUrl).mockResolvedValue({ ok: false, motivo: "a origem respondeu 500" });
    const { sincronizarFontes } = await import("@/app/api/v1/cron/catalog-feed-sync/route");

    await sincronizarFontes(clienteFalso as never);

    expect(estado.escritas.some((e) => e.tabela === "agent_inbox_items" && e.tipo === "insert")).toBe(false);
  });

  it("a primeira leitura que dá certo zera a conta e resolve o aviso", async () => {
    estado.fontes = [{ ...fonte(4), url: "https://boa.example/feed.json" }];
    vi.mocked(buscarFeedDaUrl).mockResolvedValue({ ok: true, texto: JSON.stringify([{ id: "SKU-1", nome: "Fone", preco: 10 }]) });
    const { sincronizarFontes } = await import("@/app/api/v1/cron/catalog-feed-sync/route");

    await sincronizarFontes(clienteFalso as never);

    const rastro = estado.escritas.find((e) => e.tabela === "catalog_feed_sources" && e.tipo === "update");
    expect(rastro?.valor).toMatchObject({ falhas_seguidas: 0, ultimo_erro: null });
    const resolvido = estado.escritas.find((e) => e.tabela === "agent_inbox_items" && e.tipo === "update");
    expect(resolvido?.valor).toMatchObject({ status: "resolved" });
  });
});

describe("catalog-feed-sync — o teto proporcional é FALHA da rodada", () => {
  it("feed que tiraria mais da metade de linha: nada é escrito no catálogo, e a falha conta para o aviso", async () => {
    estado.fontes = [
      { id: "f-1", organization_id: ORG_ID, url: "https://revenda.example/feed.json", formato: "json", mapeamento: {}, falhas_seguidas: 2 },
    ];
    estado.produtos = Array.from({ length: 12 }, (_, i) => ({
      id: `p-${i}`,
      id_externo: `SKU-${i}`,
      nome: `Item ${i}`,
      descricao: null,
      preco_cents: 100_000,
      fotos: null,
      quantidade: 0,
      ativo: true,
    }));
    // Só 2 dos 12 continuam no feed: 10 sairiam de linha.
    vi.mocked(buscarFeedDaUrl).mockResolvedValue({
      ok: true,
      texto: JSON.stringify([
        { id: "SKU-0", nome: "Item 0", preco: "1.000,00" },
        { id: "SKU-1", nome: "Item 1", preco: "1.000,00" },
      ]),
    });
    const { sincronizarFontes } = await import("@/app/api/v1/cron/catalog-feed-sync/route");

    const [resultado] = (await sincronizarFontes(clienteFalso as never))!;

    expect(resultado!.falhou).toContain("10 de 12");
    expect(estado.escritas.filter((e) => e.tabela === "catalog_products")).toEqual([]);
    const rastro = estado.escritas.find((e) => e.tabela === "catalog_feed_sources" && e.tipo === "update");
    expect(rastro?.valor).toMatchObject({ falhas_seguidas: 3 });
    expect(estado.escritas.some((e) => e.tabela === "agent_inbox_items" && e.tipo === "insert")).toBe(true);
  });
});

/**
 * A EMPRESA na ponta (#4871) — a rodada INTEIRA, com as duas empresas juntas.
 *
 * O defeito medido na main: `sincronizarFontes` perguntava a chave UMA vez, sem
 * `organizationId`, então a linha `desligado` de `organization_modules` era
 * ignorada — o feed da empresa que desligou continuava sendo buscado e o preço
 * dela reescrito, a cada 2 h. Aqui as duas empresas estão na MESMA batida de
 * propósito: pular a desligada não pode custar a rodada da ligada.
 */
describe("catalog-feed-sync — a empresa que desligou o módulo (#4871)", () => {
  const LIGADA = "44444444-4444-4444-8444-444444444444";
  const DESLIGADA = "55555555-5555-4555-8555-555555555555";
  const fonteDe = (id: string, organization_id: string, url: string) => ({
    id,
    organization_id,
    url,
    formato: "json" as const,
    mapeamento: {},
    falhas_seguidas: 0,
  });

  beforeEach(() => {
    estado.portaoOcioso = false;
    vi.mocked(buscarFeedDaUrl).mockResolvedValue({
      ok: true,
      texto: JSON.stringify([{ id: "SKU-1", nome: "Fone", preco: 10 }]),
    });
  });

  it("instalação ligada + empresa desligada: a desligada NÃO tem o feed buscado, e a ligada roda na MESMA execução", async () => {
    estado.fontes = [
      fonteDe("f-desligada", DESLIGADA, "https://desligada.example/feed.json"),
      fonteDe("f-ligada", LIGADA, "https://ligada.example/feed.json"),
    ];
    estado.empresasDesligadas = [DESLIGADA];
    const { sincronizarFontes } = await import("@/app/api/v1/cron/catalog-feed-sync/route");

    const resultado = (await sincronizarFontes(clienteFalso as never))!;

    // A desligada: nada sai para a internet, nada é escrito, e o motivo é a chave.
    expect(vi.mocked(buscarFeedDaUrl)).not.toHaveBeenCalledWith("https://desligada.example/feed.json");
    expect(vi.mocked(buscarFeedDaUrl)).toHaveBeenCalledWith("https://ligada.example/feed.json");
    expect(resultado[0]).toMatchObject({ organization_id: DESLIGADA, falhou: "modulo_desligado_na_empresa" });
    expect(estado.escritas.some((e) => (e.valor as { organization_id?: string }).organization_id === DESLIGADA)).toBe(false);
    // A ligada, na MESMA rodada: o produto nasce com o tenant explícito.
    expect(resultado[1]).toMatchObject({ organization_id: LIGADA, criados: 1 });
    const criado = estado.escritas.find((e) => e.tabela === "catalog_products" && e.tipo === "insert");
    expect(criado?.valor).toMatchObject({ organization_id: LIGADA, id_externo: "SKU-1" });
  });

  it("sem linha da empresa: herda a instalação e o feed dela é buscado", async () => {
    estado.fontes = [fonteDe("f-herda", LIGADA, "https://herda.example/feed.json")];
    estado.empresasDesligadas = [];
    const { sincronizarFontes } = await import("@/app/api/v1/cron/catalog-feed-sync/route");

    const resultado = (await sincronizarFontes(clienteFalso as never))!;

    expect(resultado[0]).toMatchObject({ organization_id: LIGADA, criados: 1 });
    expect(vi.mocked(buscarFeedDaUrl)).toHaveBeenCalledWith("https://herda.example/feed.json");
  });

  it("leitura da camada por empresa falhou: NINGUÉM é processado (não assume ligado)", async () => {
    estado.fontes = [
      fonteDe("f-herda", LIGADA, "https://herda.example/feed.json"),
      fonteDe("f-outra", DESLIGADA, "https://outra.example/feed.json"),
    ];
    estado.leituraDaEmpresaFalhou = true;
    const { sincronizarFontes } = await import("@/app/api/v1/cron/catalog-feed-sync/route");

    const resultado = (await sincronizarFontes(clienteFalso as never))!;

    expect(vi.mocked(buscarFeedDaUrl)).not.toHaveBeenCalled();
    expect(estado.escritas).toEqual([]);
    expect(resultado.map((f) => f.falhou)).toEqual(["modulo_desligado_na_empresa", "modulo_desligado_na_empresa"]);
  });

  it("instalação desligada: nem a empresa ligada roda — a instalação é teto", async () => {
    estado.moduloLigado = false;
    estado.fontes = [fonteDe("f-ligada", LIGADA, "https://ligada.example/feed.json")];
    const { sincronizarFontes } = await import("@/app/api/v1/cron/catalog-feed-sync/route");

    const resultado = await sincronizarFontes(clienteFalso as never);

    expect(resultado).toBeNull();
    expect(vi.mocked(buscarFeedDaUrl)).not.toHaveBeenCalled();
    expect(estado.escritas).toEqual([]);
  });
});


describe("scheduled catalog sync and concurrent source edits", () => {
  const savedAt = "2026-12-26T12:02:00.000Z";
  const stamp = "2026-12-26T12:00:00.123456+00:00";
  const original = {
    organization_id: ORG_ID, id: "source-1", ativo: true, updated_at: stamp,
    url: "https://old.example/feed.json", formato: "json", mapeamento: {},
  };
  const feed = { ok: true as const, texto: JSON.stringify([{ id: "sku", nome: "Fone", preco: 10 }]) };

  // Exercise the Supabase builder against a single mutable source. Only matching
  // writes reach the row, and an update that lost the race returns no rows.
  function database(falhas_seguidas: number, editDuringInsert = false) {
    const source = { ...original, falhas_seguidas };
    const writes: string[] = [];
    const filters: URLSearchParams[] = [];
    const resolutions: URLSearchParams[] = [];
    const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const table = url.pathname.split("/").at(-1);
      const query = url.searchParams;
      const method = init?.method ?? "GET";
      if (table === "catalog_feed_sources") {
        if (query.has("limit")) {
          const columns = query.get("select")?.split(",") ?? [];
          return Response.json([Object.fromEntries(Object.entries(source).filter(([key]) => columns.includes(key)))]);
        }
        filters.push(query);
        if (Object.entries(source).some(([key, value]) => query.has(key) && query.get(key) !== `eq.${value}`)) {
          return Response.json([]);
        }
        if (method === "PATCH") writes.push("result");
        return Response.json([{ id: source.id, updated_at: savedAt }]);
      }
      if (table === "catalog_products" && method === "GET" && !query.has("id")) return Response.json(estado.produtos);
      if (table === "catalog_products" && method === "POST") {
        writes.push("product");
        if (editDuringInsert) source.updated_at = "2026-12-26T12:01:00Z";
      }
      if (table === "agent_inbox_items") {
        writes.push(method === "POST" ? "warning" : "resolution");
        if (method === "PATCH") resolutions.push(query);
      }
      return Response.json([]);
    };
    const admin = createClient("https://supabase.example.invalid", "test-api-key", {
      auth: { persistSession: false, autoRefreshToken: false }, global: { fetch },
    });
    return { admin, source, writes, filters, resolutions };
  }

  it.each([
    ["replaced", { id: "source-2" }],
    ["disabled", { ativo: false }],
    ["edited", { updated_at: "2026-12-26T12:01:00Z" }],
  ] as const)("skips a source %s while the old feed was downloading", async (_, change) => {
    const db = database(3);
    vi.mocked(buscarFeedDaUrl).mockImplementationOnce(async () => {
      Object.assign(db.source, change);
      return feed;
    });
    const { sincronizarFontes } = await import("@/app/api/v1/cron/catalog-feed-sync/route");
    const results = await sincronizarFontes(db.admin);

    expect(db.writes).toEqual([]);
    expect(results?.[0]).toMatchObject({ falhou: "fonte_alterada", criados: 0 });
  });

  it("does not count a late failure or open a warning against the new source", async () => {
    const db = database(2);
    vi.mocked(buscarFeedDaUrl).mockImplementationOnce(async () => {
      db.source.updated_at = "2026-12-26T12:01:00Z";
      return { ok: false, motivo: "old feed offline" };
    });
    const { sincronizarFontes } = await import("@/app/api/v1/cron/catalog-feed-sync/route");
    await sincronizarFontes(db.admin);
    expect(db.writes).toEqual([]);
  });

  it("keeps the new status and warning when the source changes during a product insert", async () => {
    const db = database(3, true);
    vi.mocked(buscarFeedDaUrl).mockResolvedValueOnce(feed);
    const { sincronizarFontes } = await import("@/app/api/v1/cron/catalog-feed-sync/route");
    await sincronizarFontes(db.admin);
    expect(db.writes).toEqual(["product"]);
  });

  it("checks the organization and exact source revision on reads and writes", async () => {
    const db = database(3);
    vi.mocked(buscarFeedDaUrl).mockResolvedValueOnce(feed);
    const { sincronizarFontes } = await import("@/app/api/v1/cron/catalog-feed-sync/route");
    await sincronizarFontes(db.admin);
    expect(db.writes).toEqual(["product", "result", "resolution"]);
    expect(db.resolutions[0]?.get("created_at")).toBe(`lte.${savedAt}`);
    expect(db.filters).toHaveLength(2);
    for (const filter of db.filters) {
      expect(Object.fromEntries(filter)).toMatchObject({
        organization_id: `eq.${ORG_ID}`, id: "eq.source-1", ativo: "eq.true", updated_at: `eq.${stamp}`,
      });
    }
  });

  it("does not add a source lookup when the plan has no product changes", async () => {
    const db = database(0);
    estado.produtos = [{
      id: "p-1", id_externo: "sku", nome: "Fone", descricao: null, preco_cents: 1000,
      fotos: null, quantidade: 1, ativo: true,
    }];
    vi.mocked(buscarFeedDaUrl).mockResolvedValueOnce(feed);
    const { sincronizarFontes } = await import("@/app/api/v1/cron/catalog-feed-sync/route");
    const results = await sincronizarFontes(db.admin);
    expect(results?.[0]?.inalterados).toBe(1);
    expect(db.writes).toEqual(["result"]);
    expect(db.filters).toHaveLength(1);
  });
});
