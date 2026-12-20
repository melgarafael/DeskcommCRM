// @vitest-environment node
/**
 * PATCH /api/v1/ai/voz — a leitura de `organizations.settings` que falha não
 * pode virar `{}` e ser regravada: `settings` é compartilhado com `branding` e
 * `security`, e o merge sobre `{}` apagaria os dois. Padrão do #6707.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";

vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: vi.fn(async () => ({
    ok: true,
    organizationId: "22222222-2222-4222-8222-222222222222",
    actor: { type: "user", id: "11111111-1111-4111-8111-111111111111" },
    supabase: {},
    idioma: "pt-BR",
    via: "session",
  })),
  tetoDeEscritaDoToken: vi.fn(async () => null),
}));

function bancoComLeituraFalhando() {
  const estado: { gravado: Record<string, unknown> | null } = { gravado: null };
  const cadeia = {
    select: () => cadeia,
    eq: () => cadeia,
    update: (patch: Record<string, unknown>) => {
      estado.gravado = patch;
      return cadeia;
    },
    maybeSingle: async () =>
      estado.gravado
        ? { data: { settings: estado.gravado.settings }, error: null }
        : { data: null, error: { message: "timeout" } },
  };
  return { estado, cliente: { from: () => cadeia } };
}

describe("PATCH /api/v1/ai/voz", () => {
  beforeEach(() => vi.clearAllMocks());

  it("não regrava settings quando a leitura falha", async () => {
    const banco = bancoComLeituraFalhando();
    vi.mocked(createAdminClient).mockReturnValue(banco.cliente as unknown as ReturnType<typeof createAdminClient>);
    const { PATCH } = await import("./route");
    const res = await PATCH(
      new NextRequest("http://localhost/api/v1/ai/voz", {
        method: "PATCH",
        body: JSON.stringify({ voice_id: "21m00Tcm4TlvDq8ikWAM" }),
        headers: { "content-type": "application/json" },
      }),
    );

    expect(banco.estado.gravado).toBeNull();
    expect(vi.mocked(audit)).not.toHaveBeenCalled();
    expect(res.status).toBe(500);
    const corpo = (await res.json()) as { error?: { code?: string } };
    expect(corpo.error?.code).toBe("internal_error");
  });
});
