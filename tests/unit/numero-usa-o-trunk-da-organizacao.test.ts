/**
 * O NÚMERO (DID) SE CADASTRA COM O TRUNK QUE A ORGANIZAÇÃO SALVOU NA TELA.
 *
 * Defeito: `POST /api/v1/phone-numbers` lia só `VOIP_TRUNK_ENDPOINT`. Numa
 * instalação de fábrica (sem essa variável), a organização cadastrava o trunk
 * em Configurações › Trunk SIP, a ligação de saída o usava, e o cadastro do
 * número respondia 500 "Troncal de voz não configurado no servidor." — em
 * todo CRM instalado.
 *
 * Mede a rota de sessão (a que a tela Telefonia chama) nos três estados:
 * trunk salvo e ativo, trunk desativado, nenhum trunk — sempre sem o env.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { requireRole } from "@/lib/auth/require-role";
import { createClient } from "@/lib/supabase/server";

vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(), isServiceRoleConfigured: vi.fn(() => true) }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn(), orgAtivaDaApi: vi.fn() }));

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const ENDPOINT_DA_ORG = `org-${ORG}-trunk-endpoint`;

type Trunk = { endpoint_name: string; is_active: boolean } | null;

function clienteFalso(trunk: Trunk) {
  const inseridos: Record<string, unknown>[] = [];
  const trunkConsultadoPor: string[] = [];
  const from = (tabela: string) => {
    if (tabela === "voip_trunk_settings") {
      const q = {
        select: () => q,
        eq: (col: string, val: string) => {
          if (col === "organization_id") trunkConsultadoPor.push(val);
          return q;
        },
        maybeSingle: async () => ({ data: trunkConsultadoPor.includes(ORG) ? trunk : null, error: null }),
      };
      return q;
    }
    if (tabela === "phone_numbers") {
      return {
        insert: (linha: Record<string, unknown>) => {
          inseridos.push(linha);
          const q = {
            select: () => q,
            single: async () => ({ data: { id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", ...linha }, error: null }),
          };
          return q;
        },
      };
    }
    throw new Error(`tabela inesperada: ${tabela}`);
  };
  return { cliente: { from }, inseridos, trunkConsultadoPor };
}

function pedido() {
  return new Request("http://localhost/api/v1/phone-numbers", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ number: "+555130562494", routing_mode: "ai", is_active: true }),
  });
}

describe("POST /api/v1/phone-numbers — trunk da organização", () => {
  beforeEach(() => {
    vi.stubEnv("VOIP_TRUNK_ENDPOINT", "");
    vi.mocked(requireRole).mockResolvedValue({
      ok: true,
      user: { id: USER },
      org: { orgId: ORG, role: "manager" },
    } as never);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it("trunk salvo e ativo, sem env: cadastra e grava o endpoint da organização", async () => {
    const f = clienteFalso({ endpoint_name: ENDPOINT_DA_ORG, is_active: true });
    vi.mocked(createClient).mockResolvedValue(f.cliente as never);
    const { POST } = await import("@/app/api/v1/phone-numbers/route");

    const res = await POST(pedido() as never);

    expect(res.status).toBe(201);
    expect(f.inseridos).toHaveLength(1);
    expect(f.inseridos[0]).toMatchObject({ organization_id: ORG, trunk_endpoint: ENDPOINT_DA_ORG });
  });

  it("trunk desativado e sem env: 422 trunk_not_configured apontando a tela, nada gravado", async () => {
    const f = clienteFalso({ endpoint_name: ENDPOINT_DA_ORG, is_active: false });
    vi.mocked(createClient).mockResolvedValue(f.cliente as never);
    const { POST } = await import("@/app/api/v1/phone-numbers/route");

    const res = await POST(pedido() as never);
    const corpo = (await res.json()) as { error: { code: string; message: string } };

    expect(res.status).toBe(422);
    expect(corpo.error.code).toBe("trunk_not_configured");
    expect(corpo.error.message).toContain("Configurações › Trunk SIP");
    expect(f.inseridos).toHaveLength(0);
  });

  it("nenhum trunk salvo, com env da instalação: cadastra com o env (compatibilidade)", async () => {
    vi.stubEnv("VOIP_TRUNK_ENDPOINT", "PJSIP/trunk-da-instalacao");
    const f = clienteFalso(null);
    vi.mocked(createClient).mockResolvedValue(f.cliente as never);
    const { POST } = await import("@/app/api/v1/phone-numbers/route");

    const res = await POST(pedido() as never);

    expect(res.status).toBe(201);
    expect(f.inseridos[0]).toMatchObject({ trunk_endpoint: "PJSIP/trunk-da-instalacao" });
  });
});
