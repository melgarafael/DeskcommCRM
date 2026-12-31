import { beforeEach, describe, expect, it, vi } from "vitest";

import { contatoEhPessoal } from "@/lib/inbox/contato-e-pessoal";
import { createAdminClient } from "@/lib/supabase/admin";

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

function banco(linha: { is_personal: boolean } | null, error: { message: string } | null = null) {
  const filtros: Array<[string, unknown]> = [];
  const q = {
    select: () => q,
    eq: (coluna: string, valor: unknown) => (filtros.push([coluna, valor]), q),
    maybeSingle: async () => ({ data: linha, error }),
  };
  return { cliente: { from: () => q } as never, filtros };
}

describe("contatoEhPessoal", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([true, false])("a ficha que a sessão lê decide sozinha (is_personal=%s)", async (marca) => {
    expect(await contatoEhPessoal(banco({ is_personal: marca }).cliente, "org", "c")).toBe(marca);
    expect(createAdminClient).not.toHaveBeenCalled();
  });

  it.each([true, false])("a que ela não lê sai pelo servidor, na mesma organização (is_personal=%s)", async (marca) => {
    const servidor = banco({ is_personal: marca });
    vi.mocked(createAdminClient).mockReturnValue(servidor.cliente);
    expect(await contatoEhPessoal(banco(null).cliente, "org", "c")).toBe(marca);
    expect(servidor.filtros).toEqual([["id", "c"], ["organization_id", "org"]]);
  });

  it("falha de leitura não vira resposta", async () => {
    await expect(contatoEhPessoal(banco(null, { message: "fora do ar" }).cliente, "org", "c")).rejects.toThrow("fora do ar");
  });
});
