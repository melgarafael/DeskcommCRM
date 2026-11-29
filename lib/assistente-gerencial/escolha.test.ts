import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

import { createAdminClient } from "@/lib/supabase/admin";
import { escolhaPermitida } from "./escolha";

function preparar(respostas: Array<{ data: unknown; error: unknown }>) {
  const limit = vi.fn().mockImplementation(() => Promise.resolve(respostas.shift()));
  const cadeia: Record<string, unknown> = { limit };
  for (const metodo of ["select", "eq", "not", "is"]) cadeia[metodo] = vi.fn(() => cadeia);
  const from = vi.fn(() => cadeia);
  vi.mocked(createAdminClient).mockReturnValue({ from } as never);
  return { from, limit };
}

describe("escolha do assistente", () => {
  beforeEach(() => vi.resetAllMocks());

  it("retenta uma falha temporária de leitura sem trocar a empresa ou o modelo", async () => {
    const { from, limit } = preparar([
      { data: null, error: { code: "temporary" } },
      { data: [{ id: "credencial", models_available: ["modelo-a"] }], error: null },
    ]);
    expect(
      await escolhaPermitida("org-a", { provider: "openai-assinatura", model: "modelo-a" }),
    ).toBe("permitida");
    expect(limit).toHaveBeenCalledTimes(2);
    expect(from).toHaveBeenCalledWith("ai_provider_credentials");
  });

  it("distingue indisponibilidade persistente de credencial inexistente", async () => {
    preparar([
      { data: null, error: { code: "temporary" } },
      { data: null, error: { code: "temporary" } },
    ]);
    expect(
      await escolhaPermitida("org-a", { provider: "openai-assinatura", model: "modelo-a" }),
    ).toBe("indisponivel");
  });

  it("continua recusando modelo não autorizado na credencial", async () => {
    preparar([{ data: [{ id: "credencial", models_available: ["outro-modelo"] }], error: null }]);
    expect(
      await escolhaPermitida("org-a", { provider: "openai-assinatura", model: "modelo-a" }),
    ).toBe("invalida");
  });
});
