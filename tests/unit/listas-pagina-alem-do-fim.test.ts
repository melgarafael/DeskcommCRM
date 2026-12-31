import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({ auth: vi.fn(), teto: vi.fn(), modulo: vi.fn() }));
vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: mocks.auth,
  tetoDeEscritaDoToken: mocks.teto,
}));
vi.mock("@/lib/organizacao/capacidades", () => ({ moduloDaEmpresaLigado: mocks.modulo }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));

const ORG = "22222222-2222-4222-8222-222222222222";
const LEAD = "33333333-3333-4333-8333-333333333333";

type Resultado = {
  data: null;
  count: number | null;
  error: { code: string; message: string } | null;
};
function banco(primeiro: Resultado, segundo: Resultado) {
  const consultas: Array<{ tabela: string; filtros: Array<[string, unknown]>; opcoes?: unknown }> =
    [];
  const from = vi.fn((tabela: string) => {
    const consulta: (typeof consultas)[number] = { tabela, filtros: [] };
    consultas.push(consulta);
    const resultado = consultas.length === 1 ? primeiro : segundo;
    const builder = {
      select: (_colunas: string, opcoes: unknown) => {
        consulta.opcoes = opcoes;
        return builder;
      },
      eq: (coluna: string, valor: unknown) => {
        consulta.filtros.push([coluna, valor]);
        return builder;
      },
      order: () => builder,
      range: () => builder,
      limit: () => builder,
      then: (resolve: (value: Resultado) => unknown) => Promise.resolve(resultado).then(resolve),
    };
    return builder;
  });
  return { from, consultas };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.modulo.mockResolvedValue(true);
  mocks.teto.mockResolvedValue(null);
});

const faixa = {
  data: null,
  count: null,
  error: { code: "PGRST103", message: "Requested range not satisfiable" },
};
const contagem = { data: null, count: 21, error: null };

describe.each([
  {
    nome: "comandas",
    tabela: "sales",
    filtro: "status=open",
    coluna: "status",
    valor: "open",
    carregar: () => import("@/app/api/v1/financeiro/comandas/route"),
  },
  {
    nome: "contratos",
    tabela: "honorarios_contratos",
    filtro: `lead_id=${LEAD}`,
    coluna: "lead_id",
    valor: LEAD,
    carregar: () => import("@/app/api/v1/honorarios/contratos/route"),
  },
])("página além do fim: $nome", ({ tabela, filtro, coluna, valor, carregar }) => {
  it("reconta com os mesmos filtros e devolve o total para a tela voltar", async () => {
    const db = banco(faixa, contagem);
    mocks.auth.mockResolvedValue({ ok: true, supabase: db, organizationId: ORG });
    const { GET } = await carregar();
    const resposta = await GET(
      new NextRequest(`http://localhost/api/test?page=4&per_page=10&${filtro}`),
    );
    expect(resposta.status).toBe(200);
    expect(await resposta.json()).toMatchObject({
      data: [],
      meta: { total: 21, page: 4, per_page: 10, total_pages: 3 },
    });
    expect(db.consultas).toHaveLength(2);
    for (const consulta of db.consultas) {
      expect(consulta.tabela).toBe(tabela);
      expect(consulta.filtros).toContainEqual(["organization_id", ORG]);
      expect(consulta.filtros).toContainEqual([coluna, valor]);
    }
    expect(db.consultas[1]?.opcoes).toEqual({ count: "exact", head: true });
  });

  it("não esconde falha na contagem nem outros erros", async () => {
    const erro = { data: null, count: null, error: { code: "XX000", message: "falha" } };
    const { GET } = await carregar();
    for (const primeiro of [faixa, erro]) {
      const db = banco(primeiro, erro);
      mocks.auth.mockResolvedValue({ ok: true, supabase: db, organizationId: ORG });
      const resposta = await GET(
        new NextRequest(`http://localhost/api/test?page=4&per_page=10&${filtro}`),
      );
      expect(resposta.status).toBe(500);
    }
  });
});
