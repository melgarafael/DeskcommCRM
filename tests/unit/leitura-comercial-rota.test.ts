import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `lead_id` NA ROTA DA LEITURA COMERCIAL (#4088): o dossiê pede UM negócio. A
 * lista tem teto de 200 e ordena pelo mais parado, então o negócio com
 * atividade recente ficava de fora e o bloco sumia sem aviso.
 */
const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  carrega: vi.fn(),
}));

vi.mock("@/lib/auth/require-role", () => ({ requireRole: mocks.requireRole }));
vi.mock("@/lib/db", () => ({ portaDaAplicacao: () => ({}) }));
vi.mock("@/lib/leads/leitura-comercial", () => ({ carregaLeiturasComerciais: mocks.carrega }));

import { GET } from "@/app/api/v1/leads/leitura-comercial/route";

const ORG = "11111111-1111-4111-8111-111111111111";
const LEAD = "22222222-2222-4222-8222-222222222222";

const pedir = (query: string) =>
  GET(new NextRequest(`http://crm.local/api/v1/leads/leitura-comercial${query}`));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireRole.mockResolvedValue({
    ok: true,
    org: { orgId: ORG },
    user: { idioma: "pt-BR" },
  });
  mocks.carrega.mockResolvedValue([]);
});

describe("GET /api/v1/leads/leitura-comercial", () => {
  it("repassa o lead_id, com a organização da sessão", async () => {
    const r = await pedir(`?lead_id=${LEAD}`);
    expect(r.status).toBe(200);
    expect(mocks.carrega.mock.calls[0]![1]).toMatchObject({ organizationId: ORG, leadId: LEAD });
  });

  it("sem lead_id segue a lista da organização", async () => {
    const r = await pedir("?limite=200");
    expect(r.status).toBe(200);
    expect(mocks.carrega.mock.calls[0]![1]).toMatchObject({ organizationId: ORG, limite: 200 });
    expect(mocks.carrega.mock.calls[0]![1].leadId).toBeUndefined();
  });

  it("lead_id que não é uuid é 422 e não chega ao banco", async () => {
    const r = await pedir("?lead_id=abc");
    expect(r.status).toBe(422);
    expect(mocks.carrega).not.toHaveBeenCalled();
  });
});
