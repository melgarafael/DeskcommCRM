import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { moedaDaOrganizacao } from "./moeda-da-organizacao";

const ORG = "00000000-0000-4000-8000-00000000000a";
const OUTRA = "00000000-0000-4000-8000-00000000000b";

const estado = vi.hoisted(() => ({ configurado: true, abertos: 0 }));

vi.mock("@/lib/audit", () => ({ isServiceRoleConfigured: () => estado.configurado }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => {
    estado.abertos += 1;
    return clienteCom({ [ORG]: "BRL" }).cliente;
  },
}));

/** Só o que a leitura usa: `from(tabela).select(colunas).eq(coluna, valor).maybeSingle()`. */
function clienteCom(moedas: Record<string, string | null>) {
  const leituras: Array<{ tabela: string; coluna: string; valor: string }> = [];
  const cliente = {
    from: (tabela: string) => ({
      select: () => ({
        eq: (coluna: string, valor: string) => ({
          maybeSingle: async () => {
            leituras.push({ tabela, coluna, valor });
            return { data: valor in moedas ? { currency: moedas[valor] } : null, error: null };
          },
        }),
      }),
    }),
  } as unknown as SupabaseClient;
  return { cliente, leituras };
}

beforeEach(() => {
  estado.configurado = true;
  estado.abertos = 0;
});

describe("moedaDaOrganizacao", () => {
  it("com o cliente de quem chama, lê por ele e não abre outro, nem sem service role no ambiente", async () => {
    estado.configurado = false;
    const { cliente, leituras } = clienteCom({ [ORG]: "USD", [OUTRA]: "EUR" });

    expect(await moedaDaOrganizacao(ORG, cliente)).toBe("USD");
    expect(leituras).toEqual([{ tabela: "organizations", coluna: "id", valor: ORG }]);
    expect(estado.abertos).toBe(0);
  });

  it("sem cliente, abre o de serviço; sem service role configurado, devolve null sem abrir nada", async () => {
    expect(await moedaDaOrganizacao(ORG)).toBe("BRL");
    expect(estado.abertos).toBe(1);

    estado.configurado = false;
    expect(await moedaDaOrganizacao(ORG)).toBeNull();
    expect(estado.abertos).toBe(1);
  });

  it("returns null when the organization's currency query fails", async () => {
    const cliente = {
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: null, error: { message: "synthetic timeout" } }),
          }),
        }),
      }),
    } as unknown as SupabaseClient;
    expect(await moedaDaOrganizacao(ORG, cliente)).toBeNull();
  });

  it("organização sem linha ou com moeda em branco é null, não um código inventado", async () => {
    const { cliente } = clienteCom({ [ORG]: "  " });
    expect(await moedaDaOrganizacao(ORG, cliente)).toBeNull();
    expect(await moedaDaOrganizacao(OUTRA, cliente)).toBeNull();
  });
});
