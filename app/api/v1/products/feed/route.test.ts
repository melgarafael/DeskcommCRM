import { NextRequest } from "next/server";
import type * as NextServer from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { requireRole } from "@/lib/auth/require-role";
import { moedaDaOrganizacao } from "@/lib/catalogo/moeda-da-org";
import { buscarFeedDaUrl } from "@/lib/catalogo/feed-remoto";
import { createClient } from "@/lib/supabase/server";

/**
 * POST /api/v1/products/feed — a INTERFACE da fonte de catálogo.
 *
 * ─── O que este arquivo prova ───────────────────────────────────────────────
 *
 * `lib/catalogo/feed.test.ts` prova a REGRA (o plano). Aqui se prova o que a
 * regra não pode provar sozinha, e que é onde o defeito mora:
 *
 *  1. `dry_run` NÃO escreve — nem produto, nem fonte. Mock conta ZERO insert,
 *     update, delete e upsert;
 *  2. aplicar DESATIVA, não apaga: o UPDATE com `ativo = false` acontece e não
 *     existe DELETE em lugar nenhum;
 *  3. sem papel `manager` a rota responde 403 e não escreve nada;
 *  4. a organização vem do COOKIE: um `organization_id` no corpo é ignorado.
 *
 * O quarto é a mesma classe de bug que o teste da rota de produto avulso cobra
 * (CLAUDE.md, multi-tenancy): aceitar o escopo do corpo é escrever no catálogo
 * de outra loja com o papel de `manager` da própria.
 */

const USER_ID = "11111111-1111-4111-8111-111111111111";
const ORG_ID = "22222222-2222-4222-8222-222222222222";
const FONTE_ID = "33333333-3333-4333-8333-333333333333";
const REVISAO_NOVA = "2026-12-24T12:00:00.000Z";

type FonteFalsa = Record<string, unknown> & { id: string; updated_at: string };

const estado = vi.hoisted(() => ({
  escritas: [] as { tabela: string; tipo: string; valor: unknown }[],
  /** Os `organization_id` que a rota passou em algum `.eq()`. */
  equais: [] as [string, unknown][],
  produtos: [] as unknown[],
  fonte: null as FonteFalsa | null,
  versao: 0,
  avisos: [] as Array<{ ref_id: string; created_at: string; status: string }>,
  erroAoSalvarFonte: false,
  aoInserirProduto: null as (() => void) | null,
  limiteDaResposta: 1000,
  falhaNaProximaPagina: false,
  /** A chave `catalogo_por_feed` da instalação. */
  moduloLigado: true,
}));

/** Cliente de mentira: conta ESCRITAS e devolve as linhas combinadas na leitura. */
function cadeia(tabela: string) {
  const passo: Record<string, unknown> = {};
  const filtros: Record<string, unknown> = {};
  let depois: string | undefined;
  let limiarDoAviso: string | undefined;
  let escrita: { tipo: string; valor: Record<string, unknown> } | undefined;
  const registrar = (tipo: string) => (valor?: unknown) => {
    if (tipo === "insert" || tipo === "update" || tipo === "delete" || tipo === "upsert") {
      estado.escritas.push({ tabela, tipo, valor });
      escrita = { tipo, valor: valor as Record<string, unknown> };
    }
    return passo;
  };
  for (const verbo of ["select", "insert", "update", "delete", "upsert", "in", "order", "limit", "is", "not"]) {
    passo[verbo] = registrar(verbo);
  }
  passo.eq = (coluna: string, valor: unknown) => {
    estado.equais.push([coluna, valor]);
    filtros[coluna] = valor;
    return passo;
  };
  passo.match = (valores: Record<string, unknown>) => {
    Object.assign(filtros, valores);
    return passo;
  };
  passo.lte = (_coluna: string, valor: string) => {
    limiarDoAviso = valor;
    return passo;
  };
  passo.gt = (_coluna: string, valor: string) => {
    depois = valor;
    return passo;
  };
  function responder() {
    if (tabela === "catalog_feed_sources") {
      const fonte = estado.fonte;
      const casou = fonte && Object.entries(filtros).every(([chave, valor]) => fonte[chave] === valor);
      if (escrita?.tipo === "upsert" && estado.erroAoSalvarFonte) {
        return { data: null, error: { message: "source write unavailable" } };
      }
      if (escrita?.tipo === "upsert" || (escrita?.tipo === "update" && casou)) {
        estado.fonte = {
          ...fonte,
          ...escrita.valor,
          id: fonte?.id ?? FONTE_ID,
          updated_at: new Date(Date.UTC(2026, 11, 24, 10, 0, ++estado.versao)).toISOString(),
        };
        return { data: estado.fonte, error: null };
      }
      return { data: casou ? fonte : null, error: null };
    }
    if (tabela === "agent_inbox_items" && escrita?.tipo === "update") {
      for (const aviso of estado.avisos) {
        if ((filtros.ref_id === undefined || filtros.ref_id === aviso.ref_id) &&
          (!limiarDoAviso || aviso.created_at <= limiarDoAviso)) aviso.status = String(escrita.valor.status);
      }
    }
    if (tabela === "catalog_products" && escrita?.tipo === "insert") estado.aoInserirProduto?.();
    if (depois && estado.falhaNaProximaPagina) {
      return { data: null, error: { message: "page unavailable" } };
    }
    const produtos = estado.produtos as { id: string }[];
    const pagina = produtos
      .filter((p) => !depois || p.id > depois)
      .sort((a, b) => a.id.localeCompare(b.id))
      .slice(0, estado.limiteDaResposta);
    return { data: pagina, error: null };
  }
  const single = async () => tabela === "catalog_feed_sources" ? responder() : { data: null, error: null };
  passo.single = single;
  passo.maybeSingle = single;
  passo.then = (resolve: (v: unknown) => unknown, reject: (v: unknown) => unknown) =>
    Promise.resolve().then(responder).then(resolve, reject);
  return passo;
}

const clienteFalso = { from: (tabela: string) => cadeia(tabela) };

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => clienteFalso }));
vi.mock("@/lib/instalacao/modulos", () => ({
  // Pergunta de instalação E de empresa: a rota passou a chamar `moduloLigado`
  // duas vezes (#4871), a segunda com o `orgId` do cookie. Aqui o duplo ignora o
  // terceiro argumento de propósito — os cinco casos da camada por empresa, com a
  // decisão de VERDADE e `organization_modules` falso, ficam em
  // `tests/unit/empresa-desligada-fecha-o-feed-do-catalogo.test.ts`.
  moduloLigado: vi.fn(async (_db: unknown, modulo: string) => modulo === "catalogo_por_feed" && estado.moduloLigado),
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/catalogo/feed-remoto", () => ({ buscarFeedDaUrl: vi.fn() }));
vi.mock("@/lib/catalogo/moeda-da-org", () => ({ moedaDaOrganizacao: vi.fn(async () => "BRL") }));
vi.mock("@/lib/catalogo/fotos-por-url", () => ({
  guardarFotosPorUrl: vi.fn(async ({ produtoId, urls }: { produtoId: string; urls: string[] }) => ({
    ok: true,
    caminhos: urls.map((url: string, i: number) => `${ORG_ID}/${produtoId}/${i}-${url.split("/").pop()}`),
  })),
}));
vi.mock("@/lib/catalogo/fotos-no-bucket", () => ({ apagarDoBucket: vi.fn(async () => undefined) }));

// ─── O `after()` do Next: guardado, para o caso decidir QUANDO ele roda ──────
// O mesmo instrumento de `tests/unit/webhook-responde-antes-de-processar.test.ts`.
const depois = vi.hoisted(() => ({ tarefas: [] as Array<() => Promise<unknown>> }));
vi.mock("next/server", async (orig) => ({
  ...(await orig<typeof NextServer>()),
  after: (tarefa: () => Promise<unknown>) => {
    depois.tarefas.push(tarefa);
  },
}));
async function rodarODepois(): Promise<void> {
  for (const tarefa of depois.tarefas.splice(0)) await tarefa();
}

function pedido(corpo: unknown): NextRequest {
  return new NextRequest("http://localhost/api/v1/products/feed", {
    method: "POST",
    body: JSON.stringify(corpo),
    headers: { "content-type": "application/json" },
  });
}

const existente = {
  id: "p-existente",
  id_externo: "SKU-1",
  nome: "Fone Bluetooth",
  descricao: null,
  preco_cents: 100_000,
  fotos: null,
  quantidade: 0,
  controla_estoque: true,
  ativo: true,
};

const ITENS = [
  // existe, preço novo
  { id: "SKU-1", nome: "Fone Bluetooth", preco: "1.200,00" },
  // novo
  { id: "SKU-2", nome: "Carregador turbo", preco: 89.9 },
];

/** O produto que sumiu do feed — precisa ser DESATIVADO, e continuar na tabela. */
const SUMIU = {
  ...existente,
  id: "p-sumiu",
  id_externo: "SKU-9",
  nome: "Capa antiga",
};

beforeEach(() => {
  vi.clearAllMocks();
  estado.escritas = [];
  estado.equais = [];
  estado.produtos = [existente, SUMIU];
  estado.fonte = null;
  estado.versao = 0;
  estado.avisos = [];
  estado.erroAoSalvarFonte = false;
  estado.aoInserirProduto = null;
  estado.limiteDaResposta = 1000;
  estado.falhaNaProximaPagina = false;
  estado.moduloLigado = true;
  depois.tarefas = [];
  vi.mocked(createClient).mockResolvedValue(clienteFalso as never);
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: USER_ID, idioma: "pt" },
    org: { orgId: ORG_ID },
  } as never);
  vi.mocked(moedaDaOrganizacao).mockResolvedValue("BRL");
});

describe("POST /api/v1/products/feed — dry_run", () => {
  it.each([1000, 650])("compares products beyond the first %i returned rows", async (limite) => {
    estado.limiteDaResposta = limite;
    const produtos = Array.from({ length: 1002 }, (_, i) => ({
      ...existente,
      id: `p-${String(i).padStart(4, "0")}`,
      id_externo: `SKU-${i}`,
    }));
    estado.produtos = produtos;
    const itens = produtos.slice(0, 1001).map((p, i) => ({
      id: p.id_externo,
      nome: p.nome,
      preco: i === 1000 ? 1200 : 1000,
    }));
    const { POST } = await import("./route");

    const res = await POST(pedido({ itens }));

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      data: {
        resumo: { criar: 0, atualizar: 1, desativar: 1 },
        plano: {
          criar: [],
          atualizar: [{ id_externo: "SKU-1000", mudou: ["preco_cents"] }],
          desativar: [{ id_externo: "SKU-1001" }],
        },
      },
    });
    expect(estado.escritas).toEqual([]);
  });

  it("leaves the catalog untouched when the second page fails", async () => {
    estado.limiteDaResposta = 1;
    estado.falhaNaProximaPagina = true;
    const { POST } = await import("./route");

    const res = await POST(pedido({ itens: ITENS, dry_run: false }));

    expect(res.status).toBe(500);
    expect(estado.escritas).toEqual([]);
  });

  it("devolve o plano e NÃO escreve nada", async () => {
    const { POST } = await import("./route");

    const res = await POST(pedido({ itens: ITENS }));
    const corpo = (await res.json()) as { data: { aplicado: boolean; resumo: Record<string, number> } };

    expect(res.status).toBe(200);
    expect(corpo.data.aplicado).toBe(false);
    expect(corpo.data.resumo).toMatchObject({ criar: 1, atualizar: 1, desativar: 1, inalterados: 0 });
    // A prova do critério: nenhuma escrita de qualquer tipo.
    expect(estado.escritas).toEqual([]);
  });

  it("dry_run com URL também não grava a fonte", async () => {
    vi.mocked(buscarFeedDaUrl).mockResolvedValue({ ok: true, texto: JSON.stringify(ITENS) });
    const { POST } = await import("./route");

    const res = await POST(pedido({ url: "https://revenda.example/feed.json" }));

    expect(res.status).toBe(200);
    expect(estado.escritas).toEqual([]);
  });
});

describe("POST /api/v1/products/feed — aplicar", () => {
  it("keeps the existing price when a JSON number contains a fraction of a cent", async () => {
    const { POST } = await import("./route");
    estado.produtos = [existente];
    const itens = [
      { id: "SKU-1", nome: "Fone Bluetooth", preco: 19.999 },
      { id: "SKU-2", nome: "Carregador", preco: 29.99 },
    ];

    const res = await POST(pedido({ itens, dry_run: false }));

    expect(res.status).toBe(200);
    expect(estado.escritas.filter((e) => e.tabela === "catalog_products")).toEqual([
      expect.objectContaining({
        tipo: "insert",
        valor: expect.objectContaining({ id_externo: "SKU-2", preco_cents: 2999 }),
      }),
    ]);
    expect(await res.json()).toMatchObject({
      data: {
        resumo: { criados: 1, atualizados: 0, desativados: 0, erros: 1 },
        itens: { erros: [{ referencia: "SKU-1", motivo: expect.stringContaining("19.999") }] },
      },
    });
  });

  it("writes feed prices already expressed in cents without scaling them again", async () => {
    const { POST } = await import("./route");
    const itens = [
      { id: "SKU-1", nome: "Fone Bluetooth", preco_cents: 8990 },
      { id: "SKU-2", nome: "Carregador turbo", "preco em centavos": 2500 },
    ];

    const res = await POST(pedido({ itens, dry_run: false }));

    expect(res.status).toBe(200);
    expect(estado.escritas).toContainEqual(expect.objectContaining({
      tabela: "catalog_products",
      tipo: "update",
      valor: expect.objectContaining({ preco_cents: 8990 }),
    }));
    expect(estado.escritas).toContainEqual(expect.objectContaining({
      tabela: "catalog_products",
      tipo: "insert",
      valor: expect.objectContaining({ id_externo: "SKU-2", preco_cents: 2500 }),
    }));
  });

  it("rejects a CSV cut inside a quoted field before writing even the complete rows", async () => {
    const { POST } = await import("./route");
    const conteudo = 'id,nome,preco\nSKU-1,Headphones,50\nSKU-2,"Cable';

    const res = await POST(pedido({ formato: "csv", conteudo, dry_run: false }));

    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({
      error: { code: "validation_failed", message: expect.stringContaining("CSV") },
    });
    expect(estado.escritas).toEqual([]);
  });

  it("cria, atualiza e DESATIVA (nunca apaga)", async () => {
    const { POST } = await import("./route");

    const res = await POST(pedido({ itens: ITENS, dry_run: false }));
    const corpo = (await res.json()) as { data: { aplicado: boolean; resumo: Record<string, number> } };

    expect(res.status).toBe(200);
    expect(corpo.data.aplicado).toBe(true);
    expect(corpo.data.resumo).toMatchObject({ criados: 1, atualizados: 1, desativados: 1 });

    const inserts = estado.escritas.filter((e) => e.tipo === "insert");
    expect(inserts).toHaveLength(1);
    expect(inserts[0]!.valor).toMatchObject({ id_externo: "SKU-2", origem: "feed", organization_id: ORG_ID });

    // O desfecho do que saiu do feed é UPDATE com `ativo = false`…
    const desativacao = estado.escritas.find(
      (e) => e.tipo === "update" && (e.valor as { ativo?: boolean }).ativo === false,
    );
    expect(desativacao).toBeDefined();
    // …e NÃO existe DELETE em lugar nenhum: a linha fica para a conversa e a
    // proposta que apontam para ela.
    expect(estado.escritas.filter((e) => e.tipo === "delete")).toEqual([]);
  });

  it("guarda a fonte quando veio por URL", async () => {
    vi.mocked(buscarFeedDaUrl).mockResolvedValue({ ok: true, texto: JSON.stringify(ITENS) });
    const { POST } = await import("./route");

    const res = await POST(pedido({ url: "https://revenda.example/feed.json", dry_run: false }));

    expect(res.status).toBe(200);
    const upsert = estado.escritas.find((e) => e.tipo === "upsert");
    expect(upsert?.tabela).toBe("catalog_feed_sources");
    expect(upsert?.valor).toMatchObject({ organization_id: ORG_ID, url: "https://revenda.example/feed.json" });
  });

  it("baixa as fotos do feed e grava CAMINHO, não URL", async () => {
    const { POST } = await import("./route");

    await POST(
      pedido({
        dry_run: false,
        itens: [{ id: "SKU-3", nome: "Película", preco: 19.9, fotos: "https://cdn.example/a.jpg|https://cdn.example/b.jpg" }],
      }),
    );

    const insert = estado.escritas.find((e) => e.tipo === "insert");
    const fotos = (insert?.valor as { fotos?: string[] }).fotos ?? [];
    expect(fotos).toHaveLength(2);
    expect(fotos.every((caminho) => caminho.startsWith(`${ORG_ID}/`))).toBe(true);
    expect(fotos.some((caminho) => caminho.startsWith("http"))).toBe(false);
  });
});

describe("POST /api/v1/products/feed — autoridade e escopo", () => {
  it("sem papel `manager` responde 403 e não escreve", async () => {
    const negado = new Response(JSON.stringify({ error: { code: "forbidden_role" } }), { status: 403 });
    vi.mocked(requireRole).mockResolvedValue({
      ok: false,
      response: negado,
    } as never);
    const { POST } = await import("./route");

    const res = await POST(pedido({ itens: ITENS, dry_run: false }));

    expect(res.status).toBe(403);
    expect(estado.escritas).toEqual([]);
    expect(vi.mocked(requireRole).mock.calls[0]?.[0]).toBe("manager");
  });

  it("a organização vem do COOKIE — o `organization_id` do corpo é ignorado", async () => {
    const { POST } = await import("./route");

    await POST(
      pedido({
        dry_run: false,
        organization_id: "99999999-9999-4999-8999-999999999999",
        itens: [{ id: "SKU-4", nome: "Suporte", preco: 49 }],
      }),
    );

    const escopos = estado.equais.filter(([coluna]) => coluna === "organization_id").map(([, valor]) => valor);
    expect(escopos.length).toBeGreaterThan(0);
    expect(new Set(escopos)).toEqual(new Set([ORG_ID]));
    const insert = estado.escritas.find((e) => e.tipo === "insert");
    expect((insert?.valor as { organization_id?: string }).organization_id).toBe(ORG_ID);
  });
});

describe("POST /api/v1/products/feed — módulo `catalogo_por_feed` desligado (doc 322, A)", () => {
  it("responde 404, não busca a URL, não lê o catálogo e não escreve", async () => {
    estado.moduloLigado = false;
    vi.mocked(buscarFeedDaUrl).mockResolvedValue({ ok: true, texto: JSON.stringify(ITENS) });
    const { POST } = await import("./route");

    const res = await POST(pedido({ url: "https://revenda.example/feed.json", dry_run: false }));

    expect(res.status).toBe(404);
    expect(vi.mocked(buscarFeedDaUrl)).not.toHaveBeenCalled();
    expect(vi.mocked(requireRole)).not.toHaveBeenCalled();
    expect(estado.equais).toEqual([]);
    expect(estado.escritas).toEqual([]);
  });

  it("aplicar pela URL zera a conta de falhas da fonte e resolve o aviso da Central", async () => {
    vi.mocked(buscarFeedDaUrl).mockResolvedValue({ ok: true, texto: JSON.stringify(ITENS) });
    const { POST } = await import("./route");

    await POST(pedido({ url: "https://revenda.example/feed.json", dry_run: false }));

    const upsert = estado.escritas.find((e) => e.tipo === "upsert");
    expect(upsert?.valor).toMatchObject({ falhas_seguidas: 0, ultimo_erro: null });
    const resolvido = estado.escritas.find((e) => e.tabela === "agent_inbox_items" && e.tipo === "update");
    expect(resolvido?.valor).toMatchObject({ status: "resolved" });
  });
});

describe("POST /api/v1/products/feed — o teto proporcional", () => {
  const muitos = () =>
    Array.from({ length: 12 }, (_, i) => ({ ...existente, id: `p-${i}`, id_externo: `SKU-${i}`, nome: `Item ${i}` }));

  it("dry_run devolve a recusa para a tela mostrar", async () => {
    estado.produtos = muitos();
    const { POST } = await import("./route");

    const res = await POST(pedido({ itens: [{ id: "SKU-0", nome: "Item 0", preco: "1.000,00" }] }));
    const corpo = (await res.json()) as { data: { recusa: string | null } };

    expect(res.status).toBe(200);
    expect(corpo.data.recusa).toContain("11 de 12");
  });

  it("aplicar a rodada recusada responde 422 e não escreve nada", async () => {
    estado.produtos = muitos();
    const { POST } = await import("./route");

    const res = await POST(pedido({ itens: [{ id: "SKU-0", nome: "Item 0", preco: "1.000,00" }], dry_run: false }));

    expect(res.status).toBe(422);
    expect(estado.escritas).toEqual([]);
  });
});

describe("POST /api/v1/products/feed — lote grande em segundo plano", () => {
  const loteGrande = (limite: number) =>
    Array.from({ length: limite + 1 }, (_, i) => ({ id: `BIG-${i}`, nome: `Produto ${i}`, preco: "100,00" }));
  const inserts = () => estado.escritas.filter((e) => e.tabela === "catalog_products" && e.tipo === "insert");

  async function agendarFonteGrande() {
    const { LIMITE_SINCRONO, POST } = await import("./route");
    vi.mocked(buscarFeedDaUrl).mockResolvedValueOnce({ ok: true, texto: JSON.stringify(loteGrande(LIMITE_SINCRONO)) });
    const res = await POST(pedido({ url: "https://old.example/stock.json", dry_run: false }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ data: { em_andamento: true, fonte_salva: true } });
    expect(depois.tarefas).toHaveLength(1);
  }

  it("keeps a newer source saved by another POST when the older import has not started", async () => {
    await agendarFonteGrande();
    const { POST } = await import("./route");
    const url = "https://new.example/stock.csv";
    const mapeamento = { preco: "price" };
    vi.mocked(buscarFeedDaUrl).mockResolvedValueOnce({ ok: true, texto: "id,name,price\nNEW,New item,75" });
    const res = await POST(pedido({ url, formato: "csv", mapeamento, dry_run: false }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ data: { aplicado: true, fonte_salva: true } });

    await rodarODepois();

    expect(estado.fonte).toMatchObject({ url, formato: "csv", mapeamento });
    expect(inserts()).toHaveLength(1);
  });

  it.each([
    ["disabled", (fonte: FonteFalsa) => ({ ...fonte, ativo: false, updated_at: REVISAO_NOVA })],
    ["deleted", () => null],
    ["updated by the scheduled sync", (fonte: FonteFalsa) => ({ ...fonte, ultimo_erro: "newer status", updated_at: REVISAO_NOVA })],
  ] as const)("skips a pending import after its source has been %s", async (_estado, mudarFonte) => {
    await agendarFonteGrande();
    const fonteAtual = mudarFonte(estado.fonte!);
    estado.fonte = fonteAtual;

    await rodarODepois();

    expect(estado.fonte).toEqual(fonteAtual);
    expect(inserts()).toHaveLength(0);
    expect(estado.escritas.some((e) => e.tabela === "agent_inbox_items")).toBe(false);
  });

  it.each([false, true])("preserves a newer revision after product writes begin (write fails: %s)", async (falha) => {
    await agendarFonteGrande();
    const fonteAtual = { ...estado.fonte!, updated_at: REVISAO_NOVA, ultimo_erro: "newer status", ultimo_resumo: { erros: 1 } };
    estado.aoInserirProduto = () => {
      estado.aoInserirProduto = null;
      estado.fonte = fonteAtual;
      if (falha) throw new Error("older write failed");
    };

    await rodarODepois();

    expect(inserts().length).toBeGreaterThan(0);
    expect(estado.fonte).toEqual(fonteAtual);
    expect(estado.escritas.some((e) => e.tabela === "agent_inbox_items")).toBe(false);
  });

  it("records a write failure for the original revision", async () => {
    await agendarFonteGrande();
    estado.aoInserirProduto = () => {
      estado.aoInserirProduto = null;
      throw new Error("current write failed");
    };

    await rodarODepois();

    expect(estado.fonte).toMatchObject({ ativo: true, ultimo_erro: "current write failed" });
    expect(estado.escritas.some((e) => e.tabela === "agent_inbox_items")).toBe(false);
  });

  it("pela URL salva: responde em_andamento, e os produtos entram no after()", async () => {
    const { LIMITE_SINCRONO, POST } = await import("./route");
    vi.mocked(buscarFeedDaUrl).mockResolvedValue({ ok: true, texto: JSON.stringify(loteGrande(LIMITE_SINCRONO)) });

    const res = await POST(pedido({ url: "https://revenda.example/grande.json", dry_run: false }));
    const corpo = (await res.json()) as {
      data: { aplicado: boolean; em_andamento?: boolean; fonte_salva: boolean | null };
    };

    expect(res.status).toBe(200);
    expect(corpo.data).toMatchObject({ aplicado: false, em_andamento: true, fonte_salva: true });
    expect(depois.tarefas).toHaveLength(1);
    expect(inserts()).toHaveLength(0);
    // A fonte gravada ANTES do trabalho não diz que deu certo: a conta de falhas
    // e o último erro ficam como estavam, e o aviso da Central segue aberto.
    const antes = estado.escritas.filter((e) => e.tabela === "catalog_feed_sources" && e.tipo === "upsert");
    expect(antes).toHaveLength(1);
    expect(antes[0]!.valor).not.toHaveProperty("falhas_seguidas");
    expect(antes[0]!.valor).not.toHaveProperty("ultimo_erro");
    expect(estado.escritas.some((e) => e.tabela === "agent_inbox_items")).toBe(false);
    estado.avisos = [
      { ref_id: FONTE_ID, status: "open", created_at: "2026-12-24T09:00:00.000Z" },
      { ref_id: FONTE_ID, status: "open", created_at: REVISAO_NOVA },
    ];

    await rodarODepois();

    expect(inserts()).toHaveLength(LIMITE_SINCRONO + 1);
    expect(estado.fonte).toMatchObject({
      falhas_seguidas: 0,
      ultimo_erro: null,
      ultimo_resumo: { criados: LIMITE_SINCRONO + 1 },
    });
    expect(estado.avisos.map((aviso) => aviso.status)).toEqual(["resolved", "open"]);
  });

  it("applies synchronously when saving the source fails", async () => {
    const { LIMITE_SINCRONO, POST } = await import("./route");
    estado.erroAoSalvarFonte = true;
    vi.mocked(buscarFeedDaUrl).mockResolvedValueOnce({ ok: true, texto: JSON.stringify(loteGrande(LIMITE_SINCRONO)) });

    const res = await POST(pedido({ url: "https://old.example/stock.json", dry_run: false }));

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ data: { aplicado: true, fonte_salva: false } });
    expect(depois.tarefas).toHaveLength(0);
    expect(inserts()).toHaveLength(LIMITE_SINCRONO + 1);
  });

  it.each([
    ["itens", (lote: unknown[]) => ({ itens: lote })],
    ["conteudo", (lote: unknown[]) => ({ conteudo: JSON.stringify(lote) })],
    // O lote desta vem pela `buscarFeedDaUrl` dublada abaixo.
    ["salvar_fonte: false", () => ({ url: "https://revenda.example/avulso.json", salvar_fonte: false })],
  ])("sem fonte salva (%s) segue síncrono e devolve o desfecho por item", async (_nome, montar) => {
    const { LIMITE_SINCRONO, POST } = await import("./route");
    const lote = loteGrande(LIMITE_SINCRONO);
    vi.mocked(buscarFeedDaUrl).mockResolvedValue({ ok: true, texto: JSON.stringify(lote) });

    const res = await POST(pedido({ ...montar(lote), dry_run: false }));
    const corpo = (await res.json()) as { data: { aplicado: boolean; itens?: { criados: string[] } } };

    expect(res.status).toBe(200);
    expect(corpo.data.aplicado).toBe(true);
    expect(corpo.data.itens?.criados).toHaveLength(LIMITE_SINCRONO + 1);
    expect(depois.tarefas).toHaveLength(0);
    expect(inserts()).toHaveLength(LIMITE_SINCRONO + 1);
  });
});
