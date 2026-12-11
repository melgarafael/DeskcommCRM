import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  papel: "manager",
  buscarNegocios: vi.fn(),
  negocioPorId: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  }),
}));
vi.mock("@/lib/auth/server", () => ({
  requireAuth: vi.fn(async () => ({ id: "u-1" })),
  resolveActiveOrg: vi.fn(async () => ({ orgId: "org-1", role: mocks.papel })),
}));
vi.mock("@/lib/propostas/buscar-negocios", () => ({
  buscarNegociosParaProposta: mocks.buscarNegocios,
  negocioParaPropostaPorId: mocks.negocioPorId,
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({
    from: () => ({
      select: (campo: string) => ({
        eq: () => ({
          single: async () => ({ data: { settings: { proposals: { default_valid_days: 10 } } }, error: null }),
          maybeSingle: async () => ({
            data: campo === "timezone" ? { timezone: "America/Sao_Paulo" } : null,
            error: null,
          }),
        }),
      }),
    }),
  })),
}));
vi.mock("./_client", () => ({ NewProposalClient: () => null }));

import NewProposalPage from "./page";

const LEAD_ID = "44444444-4444-4444-8444-444444444444";
const ANTIGO = { id: LEAD_ID, title: "Antigo", contact_id: "c-1", contact: null };

async function propsDaTela(lead_id?: string | string[]) {
  return (await NewProposalPage({ searchParams: Promise.resolve({ lead_id }) })).props;
}

describe("página Nova proposta", () => {
  beforeEach(() => {
    mocks.papel = "manager";
    mocks.buscarNegocios.mockReset().mockResolvedValue([]);
    mocks.negocioPorId.mockReset().mockResolvedValue(ANTIGO);
    // 23:30 do dia 11 em São Paulo; já é dia 12 em UTC.
    vi.useFakeTimers({ now: new Date("2026-12-12T02:30:00.000Z"), toFake: ["Date"] });
  });
  afterEach(() => vi.useRealTimers());

  it("sugere a validade configurada, contada no dia da organização", async () => {
    expect((await propsDaTela()).validadePadrao).toBe("2026-12-21");
  });

  it("negócio da ficha chega escolhido mesmo fora da lista inicial", async () => {
    expect((await propsDaTela(LEAD_ID)).preselectedLead).toEqual(ANTIGO);
    expect(mocks.negocioPorId).toHaveBeenCalledWith(expect.anything(), "org-1", LEAD_ID);
  });

  it.each([undefined, "nao-e-uuid", [LEAD_ID, LEAD_ID]])("lead_id inválido (%s) não vai ao banco", async (lead_id) => {
    expect((await propsDaTela(lead_id)).preselectedLead).toBeNull();
    expect(mocks.negocioPorId).not.toHaveBeenCalled();
  });

  it.each([
    ["manager", true],
    ["agent", false],
  ])("%s pode descartar rascunho: %s", async (papel, pode) => {
    mocks.papel = papel;
    expect((await propsDaTela()).podeDescartar).toBe(pode);
  });
});
