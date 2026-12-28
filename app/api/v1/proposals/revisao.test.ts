import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";
import { POST } from "./route";

const revisao = {
  empresa: "empresa",
  usuario: "gestora",
  id: "rascunho",
  moeda: "BRL",
  precos: [2500],
};
const gravar = vi.fn();
const configuracao = vi.fn(() => ({ data: { settings: {} } }));
let preco: number;
function from(tabela: string) {
  return {
    select() {
      return this;
    },
    eq() {
      return this;
    },
    maybeSingle() {
      if (tabela === "crm_leads") return { data: { contact_id: "contato" } };
      if (tabela === "catalog_products") return { data: { preco_cents: preco, moeda: "BRL" } };
      if (tabela === "crm_proposals") return { data: null };
      throw new Error(tabela);
    },
    single() {
      return tabela === "organizations" ? configuracao() : { data: { id: revisao.id } };
    },
    insert(valor: unknown) {
      gravar(tabela, valor);
      return this;
    },
  };
}
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: () => null }));
vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: () => ({
    ok: true,
    organizationId: revisao.empresa,
    actor: { type: "user", id: revisao.usuario },
    supabase: { from },
  }),
  tetoDeEscritaDoToken: () => null,
}));
vi.mock("@/lib/propostas/porta", () => ({ sePropostasDesligadas: () => null }));
vi.mock("@/lib/catalogo/moeda-da-org", () => ({ moedaDaOrganizacao: () => "BRL" }));
vi.mock("@/lib/leads/activity-emitter", () => ({ emitLeadActivity: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));

function confirmar(mudanca: Partial<typeof revisao> = {}) {
  const req = new NextRequest("http://localhost/api/v1/proposals", {
    method: "POST",
    body: JSON.stringify({
      lead_id: "11111111-1111-4111-8111-111111111111",
      titulo: "Treinamento",
      valid_until: null,
      itens: [
        {
          product_id: "22222222-2222-4222-8222-222222222222",
          descricao: "Aula",
          quantidade: 2,
          preco_unitario_cents: 2500,
          position: 0,
        },
      ],
    }),
  });
  return POST(req, { params: Promise.resolve({}), revisao: { ...revisao, ...mudanca } });
}

beforeEach(() => {
  vi.clearAllMocks();
  preco = 2500;
});

it("relê o catálogo ao confirmar e recusa mudança de preço antes de gravar", async () => {
  preco = 2600;
  const resposta = await confirmar();
  expect(resposta.status).toBe(409);
  expect(await resposta.text()).toContain("Peça uma nova revisão");
  expect(gravar).not.toHaveBeenCalled();
});

it.each([{ moeda: "USD" }, { precos: [2500, 2500] }, { empresa: "outra" }, { usuario: "outro" }])(
  "rejeita divergência da revisão %j",
  async (mudanca) => {
    expect((await confirmar(mudanca)).status).toBe(409);
    expect(gravar).not.toHaveBeenCalled();
  },
);

it("usa a configuração atual e o id aprovado quando a proposta continua igual", async () => {
  expect((await confirmar()).status).toBe(201);
  expect(configuracao).toHaveBeenCalledOnce();
  expect(gravar).toHaveBeenCalledTimes(2);
  expect(gravar).toHaveBeenCalledWith(
    "crm_proposals",
    expect.objectContaining({
      id: revisao.id,
      organization_id: revisao.empresa,
      total_cents: 5000,
      moeda: "BRL",
    }),
  );
  expect(gravar).toHaveBeenCalledWith("crm_proposal_items", [
    expect.objectContaining({ proposal_id: revisao.id, preco_unitario_cents: 2500 }),
  ]);
});
