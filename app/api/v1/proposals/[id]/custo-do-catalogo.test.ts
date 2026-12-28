import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * O custo do catálogo na leitura da proposta (margem do editor).
 *
 * A pergunta destes testes é QUEM recebe a chave `custo_catalogo_cents`. A
 * autenticação é dublada no `resolveAuthDual` para poder variar sessão e token
 * — o resto da rota roda de verdade sobre um banco de mentira que devolve só
 * as colunas que a rota pediu.
 */

const ORG_ID = "22222222-2222-4222-8222-222222222222";
const PROPOSAL_ID = "44444444-4444-4444-8444-444444444444";
const PRODUTO_COM_CUSTO = "77777777-7777-4777-8777-777777777777";
const PRODUTO_SEM_CUSTO = "88888888-8888-4888-8888-888888888888";
const PRODUTO_EM_DOLAR = "99999999-9999-4999-8999-999999999999";

const estado = vi.hoisted(() => ({
  auth: null as null | Record<string, unknown>,
  colunasDoCatalogo: [] as string[],
  colunasDoServico: [] as string[],
}));

vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: vi.fn(async () => estado.auth),
  tetoDeEscritaDoToken: vi.fn(async () => null),
}));
vi.mock("@/lib/propostas/porta", () => ({ sePropostasDesligadas: vi.fn(async () => null) }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
// O custo é lido pelo cliente de serviço (migration 9764: a sessão não tem SELECT na coluna).
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn(() => bancoDeMentira("servico")) }));

const CATALOGO: Record<string, Record<string, unknown>> = {
  [PRODUTO_COM_CUSTO]: { id: PRODUTO_COM_CUSTO, preco_cents: 10000, custo_cents: 6113, moeda: "BRL" },
  [PRODUTO_SEM_CUSTO]: { id: PRODUTO_SEM_CUSTO, preco_cents: 5000, custo_cents: null, moeda: "BRL" },
  [PRODUTO_EM_DOLAR]: { id: PRODUTO_EM_DOLAR, preco_cents: 2000, custo_cents: 900, moeda: "USD" },
};

function linha(product_id: string | null, position: number) {
  return {
    id: `item-${position}`,
    organization_id: ORG_ID,
    proposal_id: PROPOSAL_ID,
    product_id,
    descricao: `Item ${position}`,
    quantidade: 1,
    preco_unitario_cents: 1000,
    desconto_cents: 0,
    position,
  };
}

function bancoDeMentira(quem: "sessao" | "servico" = "sessao") {
  return {
    from(tabela: string) {
      if (tabela === "crm_proposals") {
        const q = {
          select: () => q,
          eq: () => q,
          maybeSingle: async () => ({ data: { id: PROPOSAL_ID, organization_id: ORG_ID, moeda: "BRL", revision: 1 }, error: null }),
        };
        return q;
      }
      if (tabela === "crm_proposal_items") {
        const q = {
          select: () => q,
          eq: () => q,
          order: async () => ({
            data: [linha(PRODUTO_COM_CUSTO, 1000), linha(PRODUTO_SEM_CUSTO, 2000), linha(PRODUTO_EM_DOLAR, 3000), linha(null, 4000)],
            error: null,
          }),
        };
        return q;
      }
      if (tabela === "catalog_products") {
        let colunas: string[] = [];
        const q = {
          select: (pedidas: string) => {
            (quem === "sessao" ? estado.colunasDoCatalogo : estado.colunasDoServico).push(pedidas);
            colunas = pedidas.split(",").map((c) => c.trim());
            return q;
          },
          eq: () => q,
          // O banco devolve SÓ as colunas pedidas — é isso que o teste mede.
          in: async (_campo: string, ids: string[]) =>
            quem === "sessao" && colunas.includes("custo_cents")
              ? { data: null, error: { code: "42501", message: "permission denied for table catalog_products" } }
              : {
            data: ids.flatMap((pid) => {
              const produto = CATALOGO[pid];
              return produto ? [Object.fromEntries(colunas.map((c) => [c, produto[c]]))] : [];
            }),
            error: null,
          },
        };
        return q;
      }
      throw new Error(`tabela inesperada: ${tabela}`);
    },
  };
}

function autenticar(via: "session" | "token", papelDaSessao?: string) {
  estado.auth = {
    ok: true,
    organizationId: ORG_ID,
    actor: { type: via === "session" ? "user" : "token", id: "ator" },
    supabase: bancoDeMentira(),
    via,
    ...(papelDaSessao ? { papelDaSessao } : {}),
  };
}

async function ler() {
  const { GET } = await import("./route");
  const res = await GET(new NextRequest(`http://localhost/api/v1/proposals/${PROPOSAL_ID}`), {
    params: Promise.resolve({ id: PROPOSAL_ID }),
  });
  expect(res.status).toBe(200);
  const corpo = (await res.json()) as { data: { itens: Array<Record<string, unknown>> } };
  return corpo.data.itens;
}

beforeEach(() => {
  estado.colunasDoCatalogo = [];
  estado.colunasDoServico = [];
});

describe("GET /api/v1/proposals/[id] — custo do catálogo para a margem", () => {
  it.each(["manager", "admin"])("sessão %s recebe o custo atual de cada item de catálogo", async (papel) => {
    autenticar("session", papel);
    const itens = await ler();
    expect(itens.map((it) => it.custo_catalogo_cents)).toEqual([6113, null, null, null]);
    // O preço atual (N4) continua vindo, para todos os itens de catálogo.
    expect(itens.map((it) => it.preco_catalogo_atual_cents)).toEqual([10000, 5000, 2000, null]);
    // O custo veio pelo servidor; a sessão nunca pediu a coluna.
    expect(estado.colunasDoCatalogo.join(" ")).not.toContain("custo");
    expect(estado.colunasDoServico.join(" ")).toContain("custo_cents");
  });

  it("produto em outra moeda conta como custo desconhecido, nunca convertido (D11)", async () => {
    autenticar("session", "manager");
    const itens = await ler();
    expect(itens[2]?.product_id).toBe(PRODUTO_EM_DOLAR);
    expect(itens[2]?.custo_catalogo_cents).toBeNull();
  });

  it("gestor recebe o MOTIVO da outra moeda, para a margem dizer por que o item ficou fora", async () => {
    autenticar("session", "manager");
    const itens = await ler();
    // Com custo, sem custo, em dólar, à mão: só o terceiro está em outra moeda.
    expect(itens.map((it) => it.custo_catalogo_outra_moeda)).toEqual([false, false, true, false]);
    // O custo em dólar não viaja: o motivo é um booleano, nunca o valor.
    expect(JSON.stringify(itens)).not.toContain("900");
  });

  it.each(["viewer", "agent"])("sessão %s não recebe a chave nem pede a coluna de custo", async (papel) => {
    autenticar("session", papel);
    const itens = await ler();
    for (const it of itens) expect(it).not.toHaveProperty("custo_catalogo_cents");
    for (const it of itens) expect(it).not.toHaveProperty("custo_catalogo_outra_moeda");
    expect(estado.colunasDoCatalogo.join(" ")).not.toContain("custo");
    expect(estado.colunasDoServico).toEqual([]);
  });

  it("token de servidor não recebe a chave nem pede a coluna de custo", async () => {
    autenticar("token");
    const itens = await ler();
    for (const it of itens) expect(it).not.toHaveProperty("custo_catalogo_cents");
    for (const it of itens) expect(it).not.toHaveProperty("custo_catalogo_outra_moeda");
    expect(estado.colunasDoCatalogo.join(" ")).not.toContain("custo");
    expect(JSON.stringify(itens)).not.toContain("6113");
  });
});
