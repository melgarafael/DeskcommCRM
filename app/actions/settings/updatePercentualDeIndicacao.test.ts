/**
 * A comissão de indicação da INSTALAÇÃO (#6442, saída 1) pela server action.
 *
 * O que este arquivo prende:
 *   - só quem pode ESCREVER como platform admin muda o percentual; a recusa
 *     volta como `{ ok: false, error }`, sem gravar nem auditar;
 *   - a faixa é inteiro de 0 a 100: fora dela é `invalid_input`, sem gravar;
 *   - a troca grava a chave da cobrança e audita o valor anterior e o novo.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const CHAVE = "COBRANCA_COMISSAO_INDICACAO_PERCENTUAL";

const deps = vi.hoisted(() => ({
  escrita: vi.fn(),
  audit: vi.fn(),
  gravar: vi.fn(),
  valores: new Map<string, { valor: string | null; fonte: "banco" | "ambiente" | "ausente" }>(),
}));

// A action passa por escritaDeAdminOuRecusa (regra D), que chama este helper.
vi.mock("@/lib/auth/requirePlatformAdmin", () => ({ requirePlatformAdminEscrita: () => deps.escrita() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/audit", () => ({ audit: deps.audit }));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/instalacao/config", () => ({
  valorDaInstalacao: async (chave: string) => deps.valores.get(chave) ?? { valor: null, fonte: "ausente" },
  gravarPelaTela: deps.gravar,
}));

import { EscritaDePlatformAdminNegada } from "@/lib/auth/recusa-de-escrita-de-admin";

import { updatePercentualDeIndicacao } from "./updatePercentualDeIndicacao";

beforeEach(() => {
  vi.clearAllMocks();
  deps.valores.clear();
  deps.escrita.mockResolvedValue({ user: { id: "dono" } });
  deps.gravar.mockImplementation(async (chave: string, valor: string) => {
    deps.valores.set(chave, { valor, fonte: "banco" });
    return { ok: true };
  });
});

describe("updatePercentualDeIndicacao — quem pode mudar", () => {
  it("⭐ platform admin sem escrita é recusado sem gravar nem auditar", async () => {
    deps.escrita.mockRejectedValue(new EscritaDePlatformAdminNegada("forbidden_scope"));
    expect(await updatePercentualDeIndicacao({ percentual: 15 })).toEqual({
      ok: false,
      error: "forbidden_scope",
    });
    expect(deps.gravar).not.toHaveBeenCalled();
    expect(deps.audit).not.toHaveBeenCalled();
  });

  it("quem não é platform admin não passa (o gate lança e a action não engole)", async () => {
    deps.escrita.mockRejectedValue(new Error("NEXT_REDIRECT"));
    await expect(updatePercentualDeIndicacao({ percentual: 15 })).rejects.toThrow("NEXT_REDIRECT");
    expect(deps.gravar).not.toHaveBeenCalled();
    expect(deps.audit).not.toHaveBeenCalled();
  });
});

describe("updatePercentualDeIndicacao — a faixa é inteiro de 0 a 100", () => {
  it.each([101, -1, 12.5, Number.NaN])("⭐ %s é invalid_input, sem gravar", async (percentual) => {
    expect(await updatePercentualDeIndicacao({ percentual })).toEqual({ ok: false, error: "invalid_input" });
    expect(deps.gravar).not.toHaveBeenCalled();
    expect(deps.audit).not.toHaveBeenCalled();
  });

  it("0 e 100 são aceitos", async () => {
    expect(await updatePercentualDeIndicacao({ percentual: 0 })).toEqual({ ok: true });
    expect(await updatePercentualDeIndicacao({ percentual: 100 })).toEqual({ ok: true });
  });
});

describe("updatePercentualDeIndicacao — grava e audita de/para", () => {
  it("⭐ de 20 (padrão) para 15: grava a chave da cobrança e audita os dois valores", async () => {
    expect(await updatePercentualDeIndicacao({ percentual: 15 })).toEqual({ ok: true });
    expect(deps.gravar).toHaveBeenCalledWith(CHAVE, "15", { ehSegredo: false, ator: "dono" });
    expect(deps.audit).toHaveBeenCalledTimes(1);
    expect(deps.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "platform.indicacao_comissao_updated",
        actorUserId: "dono",
        resourceType: "platform_config",
        metadata: { de: 20, para: 15 },
      }),
    );
  });

  it("gravação recusada pelo banco: write_failed, sem auditar", async () => {
    deps.gravar.mockResolvedValue({ ok: false, motivo: "banco_recusou", detalhe: "fora do ar" });
    expect(await updatePercentualDeIndicacao({ percentual: 15 })).toEqual({ ok: false, error: "write_failed" });
    expect(deps.audit).not.toHaveBeenCalled();
  });
});
