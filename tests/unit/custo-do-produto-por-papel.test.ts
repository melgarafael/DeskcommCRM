import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * O custo do produto segue a régua de papel da proposta
 * (`app/api/v1/proposals/[id]/route.ts`): gestor ou acima recebe, abaixo não.
 *
 * Duas portas leem o catálogo inteiro: a rota `GET /api/v1/products` (o seletor
 * de produtos da proposta e da conversa) e a tela de Produtos (server
 * component). O banco de mentira devolve SÓ as colunas pedidas, então a
 * pergunta "a chave `custo_cents` saiu?" é respondida pelo que a porta pediu.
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
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn(async () => bancoDeMentira()) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn(() => ({})) }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: vi.fn(async () => false) }));
vi.mock("@/lib/organizacao/capacidades", () => ({ capacidadesDaOrganizacao: vi.fn(async () => []) }));
vi.mock("@/lib/catalogo/apresentacao-ligada", () => ({ apresentacaoDoCatalogoLigada: vi.fn(async () => false) }));
vi.mock("@/app/app/products/_client", () => ({ ProdutosClient: () => null }));
vi.mock("@/app/app/products/_fonte-do-feed", () => ({ FonteDoFeed: () => null }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));

function bancoDeMentira() {
  let colunas: string[] = [];
  const projetadas = () => [Object.fromEntries(colunas.filter((c) => c in LINHA).map((c) => [c, LINHA[c as keyof typeof LINHA]]))];
  const resultado = () => ({ data: projetadas(), error: null, count: 1 });
  const q = {
    select: (pedidas: string) => {
      colunas = pedidas.split(",").map((c) => c.trim());
      return q;
    },
    eq: () => q,
    or: () => q,
    order: () => q,
    range: async () => resultado(),
    limit: async () => resultado(),
  };
  return { from: () => q };
}

function sessao(papel: string) {
  return { ok: true, organizationId: ORG_ID, via: "session", papelDaSessao: papel, supabase: bancoDeMentira() };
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
    estado.auth = { ok: true, organizationId: ORG_ID, via: "token", supabase: bancoDeMentira() };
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
