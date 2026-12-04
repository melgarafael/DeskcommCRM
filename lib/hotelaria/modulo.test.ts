import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const estado = vi.hoisted(() => ({ instalado: true, falhaNoModulo: false }));
vi.mock("@/lib/instalacao/modulos", () => ({
  moduloLigado: async (_db: unknown, modulo: string) => {
    if (estado.falhaNoModulo) throw new Error("banco fora do ar");
    return modulo === "hotelaria" && estado.instalado;
  },
}));

import { hotelariaAtivaNaEmpresa, hotelariaDeclarada } from "@/lib/schemas/settings";

import { HOTELARIA_CHAVE, hotelariaLigada } from "./modulo";

/** A linha da organização como o PostgREST a devolve (ou o erro dele). */
function db(linha: { settings?: unknown; status?: string } | null, erro: unknown = null, lanca = false): SupabaseClient {
  return {
    from: (tabela: string) => {
      expect(tabela).toBe("organizations");
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => {
              if (lanca) throw new Error("socket derrubado");
              return { data: linha, error: erro };
            },
          }),
        }),
      };
    },
  } as unknown as SupabaseClient;
}

const ligada = { hotelaria: { ativa: true } };

beforeEach(() => {
  estado.instalado = true;
  estado.falhaNoModulo = false;
});

describe("settings.hotelaria — só o true explícito liga", () => {
  it("a chave é 'hotelaria'", () => {
    expect(HOTELARIA_CHAVE).toBe("hotelaria");
  });
  it("ativa true liga", () => {
    expect(hotelariaAtivaNaEmpresa(ligada)).toBe(true);
    expect(hotelariaDeclarada(ligada)).toEqual({ ativa: true });
  });
  it.each([null, undefined, "x", [], {}, { hotelaria: true }, { hotelaria: { ativa: "true" } }, { hotelaria: { ativa: false } }, { hotelaria: { ativa: 1 } }])(
    "ausente, 'true' em texto, false ou lixo → desligado, sem lançar: %j",
    (settings) => {
      expect(hotelariaAtivaNaEmpresa(settings)).toBe(false);
      expect(hotelariaDeclarada(settings)).toEqual({ ativa: false });
    },
  );
});

describe("hotelariaLigada — módulo instalado E empresa operante E chave da empresa", () => {
  it("módulo instalado + settings.hotelaria.ativa true + org ativa → true", async () => {
    expect(await hotelariaLigada(db({ settings: ligada, status: "active" }), "org-a")).toBe(true);
  });
  it("ativa ausente, 'true' em texto ou false → false", async () => {
    for (const settings of [{}, { hotelaria: { ativa: "true" } }, { hotelaria: { ativa: false } }]) {
      expect(await hotelariaLigada(db({ settings, status: "active" }), "org-a"), JSON.stringify(settings)).toBe(false);
    }
  });
  it("módulo não instalado com ativa true → false", async () => {
    estado.instalado = false;
    expect(await hotelariaLigada(db({ settings: ligada, status: "active" }), "org-a")).toBe(false);
  });
  it("org suspensa → false", async () => {
    expect(await hotelariaLigada(db({ settings: ligada, status: "suspended" }), "org-a")).toBe(false);
  });
  it("organização inexistente → false", async () => {
    expect(await hotelariaLigada(db(null), "org-a")).toBe(false);
  });
  it("erro de banco → false, sem lançar", async () => {
    expect(await hotelariaLigada(db(null, { message: "permission denied" }), "org-a")).toBe(false);
    expect(await hotelariaLigada(db(null, null, true), "org-a")).toBe(false);
    estado.falhaNoModulo = true;
    expect(await hotelariaLigada(db({ settings: ligada, status: "active" }), "org-a")).toBe(false);
  });
});
