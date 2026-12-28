import { describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ eq: vi.fn(), tabela: vi.fn(), erro: vi.fn(), resposta: { error: null as unknown } }));

vi.mock("@/lib/logger", () => ({ logger: { error: m.erro } }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (t: string) => {
      m.tabela(t);
      const c = {
        delete: () => c,
        eq: (...a: unknown[]) => (m.eq(...a), c),
        then: (ok: (v: unknown) => void) => ok(m.resposta),
      };
      return c;
    },
  }),
}));

const { zerarTentativasNoServico } = await import("./tentativas-no-servico");

describe("zerarTentativasNoServico", () => {
  it("apaga só o contador pedido, só da pessoa", async () => {
    await zerarTentativasNoServico("u1", "senha");
    expect(m.tabela).toHaveBeenCalledWith("auth_tentativas");
    expect(m.eq.mock.calls).toEqual([["user_id", "u1"], ["tipo", "senha"]]);
    expect(m.erro).not.toHaveBeenCalled();
  });

  it("falha do banco é registrada e não sobe para quem já trocou a senha", async () => {
    m.resposta = { error: { message: "fora do ar" } };
    await expect(zerarTentativasNoServico("u1", "mfa")).resolves.toBeUndefined();
    expect(m.erro).toHaveBeenCalledWith("tentativas_no_servico_nao_zeradas", expect.objectContaining({ tipo: "mfa", message: "fora do ar" }));
  });
});
