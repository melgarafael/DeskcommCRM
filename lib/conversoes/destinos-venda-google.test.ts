import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  listarDestinosVendaGoogle,
  selecionarDestinoVendaGoogle,
  type DestinoDeVendaGoogle,
} from "./destinos-venda-google";
import { haOutraContaGoogle } from "./leitura-da-atribuicao";

const destino: DestinoDeVendaGoogle = {
  id: "destino",
  googleCustomerId: "1111111111",
  googleLoginCustomerId: null,
  googleActionId: "123",
  enabled: true,
  configuredAt: "2026-11-27T00:00:00Z",
};

describe("destinos da venda Google", () => {
  it("só escolhe igualdade explícita ligada, sem fallback para a primeira linha", () => {
    const outro = { ...destino, id: "outro", googleCustomerId: "2222222222" };
    expect(selecionarDestinoVendaGoogle([destino, outro], "2222222222")).toBe(outro);
    expect(selecionarDestinoVendaGoogle([destino], undefined)).toBeNull();
    expect(selecionarDestinoVendaGoogle([destino], "3333333333")).toBeNull();
    expect(
      selecionarDestinoVendaGoogle([{ ...destino, enabled: false }], destino.googleCustomerId),
    ).toBeNull();
  });

  it("lista destinos pausados e filtra a organização mesmo com client administrativo", async () => {
    const eq = vi
      .fn()
      .mockReturnValue({
        order: async () => ({
          data: [
            {
              id: "d",
              google_customer_id: "1111111111",
              google_login_customer_id: null,
              google_action_id: "123",
              enabled: false,
              configured_at: destino.configuredAt,
            },
          ],
          error: null,
        }),
      });
    const admin = { from: vi.fn().mockReturnValue({ select: () => ({ eq }) }) };
    expect(
      await listarDestinosVendaGoogle(admin as unknown as SupabaseClient, "org-certa"),
    ).toEqual([{ ...destino, id: "d", enabled: false }]);
    expect(eq).toHaveBeenCalledWith("organization_id", "org-certa");
  });

  it("falha de leitura é erro, nunca uma lista vazia que autorize o destino global", async () => {
    const q = {
      select: () => q,
      eq: () => q,
      order: async () => ({ data: null, error: { message: "offline" } }),
    };
    await expect(
      listarDestinosVendaGoogle({ from: () => q } as unknown as SupabaseClient, "org"),
    ).rejects.toThrow("Não foi possível ler");
  });

  it("uma conta de venda pausada ainda impede a tolerância de conta única", async () => {
    const consultas: Array<{ tabela: string; filtros: Record<string, unknown> }> = [];
    const admin = {
      from(tabela: string) {
        const filtros: Record<string, unknown> = {};
        consultas.push({ tabela, filtros });
        const q = {
          select: () => q,
          eq: (k: string, v: unknown) => {
            filtros[k] = v;
            return q;
          },
          neq: (k: string, v: unknown) => {
            filtros[`neq.${k}`] = v;
            return q;
          },
          limit: () => q,
          maybeSingle: async () => ({
            data:
              tabela === "google_ads_purchase_destinations"
                ? { google_customer_id: "2222222222", enabled: false }
                : null,
            error: null,
          }),
        };
        return q;
      },
    };
    expect(await haOutraContaGoogle(admin as unknown as SupabaseClient, "org", "1111111111")).toBe(
      true,
    );
    expect(consultas.every((q) => q.filtros.organization_id === "org")).toBe(true);
    expect(consultas.at(-1)?.filtros).not.toHaveProperty("enabled");
  });
});
