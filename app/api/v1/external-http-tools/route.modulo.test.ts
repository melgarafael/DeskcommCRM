/**
 * #2486 — a rota de cadastro da ferramenta externa HTTP segue o módulo opcional
 * `http_externo`, desligado de fábrica. Desligado, ela recusa com 422 e o motivo
 * do módulo antes de autenticar, ler o corpo ou tocar no banco.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  modulo: vi.fn<(db: unknown, chave: string, org?: string | null) => Promise<boolean>>(),
  support: vi.fn(async () => null),
  role: vi.fn(async () => ({
    ok: false as const,
    response: new Response(JSON.stringify({ error: { code: "unauthorized" } }), {
      status: 401,
      headers: { "content-type": "application/json" },
    }),
  })),
}));

vi.mock("@/lib/instalacao/modulos", () => ({
  moduloLigado: (db: unknown, chave: string, org?: string | null) => h.modulo(db, chave, org),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: () => h.support() }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: () => h.role() }));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({
  checkRateLimit: async () => ({ allowed: true }),
}));

import { GET, POST } from "./route";

function pedido() {
  return new NextRequest("http://localhost/api/v1/external-http-tools", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({}),
  });
}

beforeEach(() => {
  h.modulo.mockReset();
  h.support.mockClear();
  h.role.mockClear();
});

describe("módulo http_externo desligado (#2486)", () => {
  it("POST recusa com 422 e o motivo do módulo, sem ler o corpo nem chamar auth/banco", async () => {
    h.modulo.mockResolvedValue(false);

    const resposta = await POST(pedido());

    expect(resposta.status).toBe(422);
    const corpo = (await resposta.json()) as { error?: { code?: string } };
    expect(corpo.error?.code).toBe("modulo_desligado");
    expect(h.modulo.mock.calls[0]?.[1]).toBe("http_externo");
    expect(h.support).not.toHaveBeenCalled();
    expect(h.role).not.toHaveBeenCalled();
  });

  it("GET também recusa com 422 e o motivo do módulo", async () => {
    h.modulo.mockResolvedValue(false);

    const resposta = await GET();

    expect(resposta.status).toBe(422);
    const corpo = (await resposta.json()) as { error?: { code?: string } };
    expect(corpo.error?.code).toBe("modulo_desligado");
    expect(h.modulo.mock.calls[0]?.[1]).toBe("http_externo");
  });
});

describe("controle: módulo http_externo ligado", () => {
  it("POST passa do portão do módulo e chega à autenticação", async () => {
    h.modulo.mockResolvedValue(true);

    const resposta = await POST(pedido());

    expect(resposta.status).toBe(401);
    expect(h.role).toHaveBeenCalled();
  });

  it("GET passa do portão do módulo e chega à autenticação", async () => {
    h.modulo.mockResolvedValue(true);

    const resposta = await GET();

    expect(resposta.status).toBe(401);
    expect(h.role).toHaveBeenCalled();
  });
});
