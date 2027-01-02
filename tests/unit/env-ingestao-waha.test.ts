import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Importa o contrato real do boot; não replica o schema para testá-lo.
beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("NEXT_PHASE", "");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://test-placeholder.invalid");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-ficticio");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-role-ficticio");
  vi.stubEnv("WAHA_INGESTAO_REPLICA_UNICA", undefined);
  vi.stubEnv("WAHA_REPLAY_NOT_BEFORE", undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("configuração da ingestão no boot", () => {
  it("instalação existente sem as opções preserva paralelismo e todo o acervo", async () => {
    const { env } = await import("@/lib/env");
    expect(env.WAHA_INGESTAO_REPLICA_UNICA).toBe("false");
    expect(env.WAHA_REPLAY_NOT_BEFORE).toBe("");
  });

  it.each(["true", "false"])("aceita a escolha explícita %s", async (valor) => {
    vi.stubEnv("WAHA_INGESTAO_REPLICA_UNICA", valor);
    expect((await import("@/lib/env")).env.WAHA_INGESTAO_REPLICA_UNICA).toBe(valor);
  });

  it.each(["TRUE", "1", "sim", ""])("recusa opção inválida %j antes do cron", async (valor) => {
    vi.stubEnv("WAHA_INGESTAO_REPLICA_UNICA", valor);
    await expect(import("@/lib/env")).rejects.toThrow("Variáveis de ambiente inválidas");
    expect(console.error).toHaveBeenCalledWith(expect.objectContaining({
      WAHA_INGESTAO_REPLICA_UNICA: expect.any(Array),
    }));
  });

  it.each(["", "2026-12-01T10:00:00Z", "2026-12-01T07:00:00-03:00"])(
    "aceita corte vazio ou instante inequívoco %j",
    async (valor) => {
      vi.stubEnv("WAHA_REPLAY_NOT_BEFORE", valor);
      expect((await import("@/lib/env")).env.WAHA_REPLAY_NOT_BEFORE).toBe(valor);
    },
  );

  it.each([
    "ontem",
    "2026-12-01",
    "2026-12-01T10:00:00",
    "2026-02-30T10:00:00Z",
    "2026-13-01T10:00:00Z",
  ])("recusa corte inválido ou ambíguo %j no boot", async (valor) => {
    vi.stubEnv("WAHA_INGESTAO_REPLICA_UNICA", "true");
    vi.stubEnv("WAHA_REPLAY_NOT_BEFORE", valor);
    await expect(import("@/lib/env")).rejects.toThrow("Variáveis de ambiente inválidas");
    expect(console.error).toHaveBeenCalledWith(expect.objectContaining({
      WAHA_REPLAY_NOT_BEFORE: expect.any(Array),
    }));
  });

  it("o build sem as opções não precisa de configuração de recuperação", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXT_PHASE", "phase-production-build");
    const { env } = await import("@/lib/env");
    expect(env.WAHA_INGESTAO_REPLICA_UNICA).toBe("false");
    expect(env.WAHA_REPLAY_NOT_BEFORE).toBe("");
  });
});
