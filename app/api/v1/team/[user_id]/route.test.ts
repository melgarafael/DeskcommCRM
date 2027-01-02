import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { requireRole } from "@/lib/auth/require-role";
import { createClient } from "@/lib/supabase/server";
import { audit } from "@/lib/audit";

/**
 * #6103 — a Equipe oferece DOIS papéis (Atendente e Administrador), e a regra
 * vale no SERVIDOR.
 *
 * O seletor da tela é apresentação: quem grava `user_organizations.role` é esta
 * rota. Enquanto ela aceitasse os quatro valores do CHECK, "só dois papéis" era
 * uma promessa da interface — qualquer requisição fora dela criava Gerente de
 * novo, e o vocabulário que a issue veio encerrar continuava vivo por baixo.
 *
 * O que NÃO muda aqui, e o teste fixa:
 *   • `admin` e `agent` continuam graváveis;
 *   • quem JÁ é `manager`/`viewer` continua existindo e pode ser levado para um
 *     dos dois papéis oferecidos — a recusa é sobre CONCEDER o papel, não sobre
 *     os vínculos que já estão no banco.
 */
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({
  requireSupportWrite: vi.fn(async () => null),
}));
vi.mock("@/lib/audit", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  audit: vi.fn(async () => undefined),
}));

const ORG = "11111111-1111-4111-8111-111111111111";
const ADMIN = "22222222-2222-4222-8222-222222222222";
const ALVO = "33333333-3333-4333-8333-333333333333";

let ultimoUpdate: Record<string, unknown> | null = null;

function mockBanco(membro: { id: string; user_id: string; role: string; revoked_at: string | null }) {
  ultimoUpdate = null;
  const update = vi.fn((valores: Record<string, unknown>) => {
    ultimoUpdate = valores;
    return { eq: vi.fn(async () => ({ error: null })) };
  });

  vi.mocked(createClient).mockResolvedValue({
    from: () => ({
      select: (_cols: string, headOpts?: { count?: string; head?: boolean }) => {
        if (headOpts?.head) {
          return {
            eq: () => ({
              eq: () => ({
                is: async () => ({ count: 2, error: null }),
              }),
            }),
          };
        }
        return {
          eq: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: membro, error: null }),
            }),
          }),
        };
      },
      update,
    }),
  } as never);
}

function pedido(role: string) {
  return new NextRequest("http://localhost/api/v1/team/x", {
    method: "PATCH",
    body: JSON.stringify({ role }),
  });
}

const ctx = { params: Promise.resolve({ user_id: ALVO }) };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: ADMIN, idioma: "pt-BR" },
    org: { orgId: ORG, role: "admin" },
  } as never);
});

describe("#6103 — papéis que a Equipe oferece", () => {
  it("grava os dois papéis oferecidos: Atendente (`agent`)", async () => {
    mockBanco({ id: "m1", user_id: ALVO, role: "admin", revoked_at: null });
    const { PATCH } = await import("./route");

    const res = await PATCH(pedido("agent"), ctx);

    expect(res.status).toBe(200);
    expect(ultimoUpdate).toEqual({ role: "agent", updated_at: expect.any(String) });
  });

  it("grava os dois papéis oferecidos: Administrador (`admin`)", async () => {
    mockBanco({ id: "m1", user_id: ALVO, role: "agent", revoked_at: null });
    const { PATCH } = await import("./route");

    const res = await PATCH(pedido("admin"), ctx);

    expect(res.status).toBe(200);
    expect(ultimoUpdate).toEqual({ role: "admin", updated_at: expect.any(String) });
  });

  it("recusa `manager` — o Gerente não se cria mais pela API, e nada é gravado", async () => {
    mockBanco({ id: "m1", user_id: ALVO, role: "agent", revoked_at: null });
    const { PATCH } = await import("./route");

    const res = await PATCH(pedido("manager"), ctx);
    const body = await res.json();

    expect(res.status).toBe(422);
    expect(body.error.details.fieldErrors.role[0]).toContain("Gerente");
    expect(ultimoUpdate).toBeNull();
    expect(audit).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: "team.role_changed" }),
    );
  });

  it("recusa `viewer` — dois papéis são dois, não três", async () => {
    mockBanco({ id: "m1", user_id: ALVO, role: "agent", revoked_at: null });
    const { PATCH } = await import("./route");

    const res = await PATCH(pedido("viewer"), ctx);

    expect(res.status).toBe(422);
    expect(ultimoUpdate).toBeNull();
  });

  it("quem JÁ é Gerente continua sendo membro e pode ser levado a Administrador", async () => {
    mockBanco({ id: "m1", user_id: ALVO, role: "manager", revoked_at: null });
    const { PATCH } = await import("./route");

    const res = await PATCH(pedido("admin"), ctx);

    expect(res.status).toBe(200);
    expect(ultimoUpdate).toEqual({ role: "admin", updated_at: expect.any(String) });
  });

  it("promover a admin quando há um único admin continua sendo permitido (não é rebaixamento)", async () => {
    mockBanco({ id: "m1", user_id: ALVO, role: "agent", revoked_at: null });
    const { PATCH } = await import("./route");

    const res = await PATCH(pedido("admin"), ctx);

    expect(res.status).toBe(200);
  });
});
