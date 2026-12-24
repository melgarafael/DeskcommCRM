import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * O custo do produto segue a régua de papel da proposta
 * (`app/api/v1/proposals/[id]/route.ts`): gestor ou acima recebe, abaixo não.
 *
 * Duas portas leem o catálogo inteiro: a rota `GET /api/v1/products` (o seletor
 * de produtos da proposta e da conversa) e a tela de Produtos (server
 * component). O banco de mentira devolve SÓ as colunas pedidas e imita o
 * privilégio por coluna da migration 9764: o cliente da SESSÃO que pede
 * `custo_cents` recebe `permission denied`; só o cliente de serviço lê o custo.
 */

const ORG_ID = "22222222-2222-4222-8222-222222222222";
const LINHA = {
  id: "77777777-7777-4777-8777-777777777777",
  codigo: "IP15",
  nome: "iPhone 15",
  preco_cents: 549900,
  moeda: "BRL",
  custo_cents: 410000,
  ativo: true,
  fotos: [],
};

const estado = vi.hoisted(() => ({
  auth: null as null | Record<string, unknown>,
  papelDaTela: "agent",
}));

vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: vi.fn(async () => estado.auth),
  tetoDeEscritaDoToken: vi.fn(async () => null),
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/auth/server", () => ({
  requireAuth: vi.fn(async () => ({ id: "u1", idioma: "pt-BR", is_platform_admin: false, support: null })),
  resolveActiveOrg: vi.fn(async () => ({ orgId: ORG_ID, role: estado.papelDaTela })),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn(async () => bancoDeMentira("sessao")) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn(() => bancoDeMentira("servico")) }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: vi.fn(async () => false) }));
vi.mock("@/lib/organizacao/capacidades", () => ({ capacidadesDaOrganizacao: vi.fn(async () => []) }));
vi.mock("@/lib/catalogo/apresentacao-ligada", () => ({ apresentacaoDoCatalogoLigada: vi.fn(async () => false) }));
vi.mock("@/app/app/products/_client", () => ({ ProdutosClient: () => null }));
vi.mock("@/app/app/products/_fonte-do-feed", () => ({ FonteDoFeed: () => null }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));

function bancoDeMentira(quem: "sessao" | "servico") {
  let colunas: string[] = [];
  const resultado = () => {
    if (quem === "sessao" && colunas.includes("custo_cents")) {
      return { data: null, error: { code: "42501", message: "permission denied for table catalog_products" }, count: null };
    }
    const linha = Object.fromEntries(colunas.filter((c) => c in LINHA).map((c) => [c, LINHA[c as keyof typeof LINHA]]));
    return { data: [linha], error: null, count: 1 };
  };
  const q = {
    select: (pedidas: string) => {
      colunas = pedidas.split(",").map((c) => c.trim());
      return q;
    },
    update: () => q,
    eq: () => q,
    in: () => q,
    maybeSingle: () => Promise.resolve(resultado()).then((r) => ({ ...r, data: r.data?.[0] ?? null })),
    or: () => q,
    order: () => q,
    range: () => q,
    limit: () => q,
    then: (resolver: (r: ReturnType<typeof resultado>) => unknown) => Promise.resolve(resultado()).then(resolver),
  };
  return { from: () => q };
}

function sessao(papel: string) {
  return {
    ok: true,
    organizationId: ORG_ID,
    via: "session",
    papelDaSessao: papel,
    actor: { type: "user", id: "u1" },
    supabase: bancoDeMentira("sessao"),
  };
}

async function listarPelaRota(): Promise<Array<Record<string, unknown>>> {
  const { GET } = await import("@/app/api/v1/products/route");
  const resposta = await GET(new NextRequest("http://localhost/api/v1/products", { method: "GET" }));
  expect(resposta.status).toBe(200);
  return ((await resposta.json()) as { data: Array<Record<string, unknown>> }).data;
}

async function listarPelaTela(): Promise<Array<Record<string, unknown>>> {
  const { default: ProdutosPage } = await import("@/app/app/products/page");
  const elemento = (await ProdutosPage({ searchParams: Promise.resolve({}) })) as {
    props: { inicial: Array<Record<string, unknown>> };
  };
  return elemento.props.inicial;
}

beforeEach(() => {
  estado.auth = null;
});

describe("GET /api/v1/products — custo só para gestor ou acima", () => {
  it.each(["viewer", "agent"])("sessão %s não recebe a chave do custo", async (papel) => {
    estado.auth = sessao(papel);
    const [produto] = await listarPelaRota();
    expect(produto).toMatchObject({ codigo: "IP15", preco_cents: 549900, moeda: "BRL" });
    expect(produto).not.toHaveProperty("custo_cents");
  });

  it.each(["manager", "admin"])("sessão %s recebe o custo", async (papel) => {
    estado.auth = sessao(papel);
    const [produto] = await listarPelaRota();
    expect(produto).toMatchObject({ custo_cents: 410000 });
  });

  // A rota já exige token admin (`tokenRole: "admin"`): quem chega aqui por token está acima de gestor.
  it("token (já admin) recebe o custo", async () => {
    estado.auth = { ok: true, organizationId: ORG_ID, via: "token", supabase: bancoDeMentira("servico") };
    const [produto] = await listarPelaRota();
    expect(produto).toMatchObject({ custo_cents: 410000 });
  });
});

describe("tela de Produtos — custo só vai ao navegador de gestor ou acima", () => {
  it.each(["viewer", "agent"])("%s não recebe a chave do custo", async (papel) => {
    estado.papelDaTela = papel;
    const [produto] = await listarPelaTela();
    expect(produto).toMatchObject({ codigo: "IP15", preco_cents: 549900 });
    expect(produto).not.toHaveProperty("custo_cents");
  });

  it.each(["manager", "admin"])("%s recebe o custo", async (papel) => {
    estado.papelDaTela = papel;
    const [produto] = await listarPelaTela();
    expect(produto).toMatchObject({ custo_cents: 410000 });
  });
});

describe("PATCH /api/v1/products/:id — o custo volta ao gestor, lido pelo servidor", () => {
  it("manager por sessão grava e recebe o custo sem a sessão pedir a coluna", async () => {
    estado.auth = sessao("manager");
    const { PATCH } = await import("@/app/api/v1/products/[id]/route");
    const resposta = await PATCH(
      new NextRequest(`http://localhost/api/v1/products/${LINHA.id}`, {
        method: "PATCH",
        body: JSON.stringify({ custo_cents: 410000 }),
        headers: { "content-type": "application/json" },
      }),
      { params: Promise.resolve({ id: LINHA.id }) },
    );
    expect(resposta.status).toBe(200);
    expect(((await resposta.json()) as { data: unknown }).data).toMatchObject({ codigo: "IP15", custo_cents: 410000 });
  });
});
