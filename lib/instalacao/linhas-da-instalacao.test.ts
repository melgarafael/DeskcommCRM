// @vitest-environment node
/**
 * `linhasDaInstalacao` e `gravarLinhasDaInstalacao` — a leitura que NÃO engole o
 * erro (quem decide por falha fechada precisa distinguir "o banco não falou" de
 * "ninguém escolheu") e a escrita de várias linhas num `upsert` só.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  resposta: { data: null as unknown, error: null as { message: string } | null },
  lanca: false,
  upserts: [] as Array<{ linhas: unknown; opcoes: unknown }>,
  filtro: [] as string[],
}));

vi.mock("@/lib/crypto/aes_gcm", () => ({}));
vi.mock("@/lib/env", () => ({ env: {} }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: () => {
      const q = {
        select: () => q,
        in: (_coluna: string, chaves: string[]) => ((h.filtro = chaves), q),
        abortSignal: async () => {
          if (h.lanca) throw new Error("rede caiu");
          return h.resposta;
        },
        upsert: async (linhas: unknown, opcoes: unknown) => {
          h.upserts.push({ linhas, opcoes });
          return { error: h.resposta.error };
        },
      };
      return q;
    },
  }),
}));

import { gravarLinhasDaInstalacao, linhasDaInstalacao } from "./config";

beforeEach(() => {
  h.resposta = { data: null, error: null };
  h.lanca = false;
  h.upserts.length = 0;
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

describe("linhasDaInstalacao", () => {
  it("devolve só as linhas de knob que existem — segredo nunca", async () => {
    h.resposta.data = [
      { chave: "RECADOS_GERAL", valor: "desligado", eh_segredo: false },
      { chave: "UM_SEGREDO", valor: null, eh_segredo: true },
    ];
    const linhas = await linhasDaInstalacao(["RECADOS_GERAL", "RECADOS_AVISOS", "UM_SEGREDO"]);
    expect(h.filtro).toEqual(["RECADOS_GERAL", "RECADOS_AVISOS", "UM_SEGREDO"]);
    expect(linhas).toEqual(new Map([["RECADOS_GERAL", "desligado"]]));
  });

  it("banco que recusa ou que não responde → `\"erro\"`, nunca um mapa vazio", async () => {
    h.resposta.error = { message: "permission denied" };
    expect(await linhasDaInstalacao(["RECADOS_GERAL"])).toBe("erro");
    h.resposta.error = null;
    h.lanca = true;
    expect(await linhasDaInstalacao(["RECADOS_GERAL"])).toBe("erro");
  });
});

describe("gravarLinhasDaInstalacao", () => {
  it("um upsert só, como knob escrito por pessoa", async () => {
    expect(await gravarLinhasDaInstalacao({ RECADOS_GERAL: "ligado", RECADOS_AVISOS: "desligado" }, "u1")).toBe(true);
    expect(h.upserts).toHaveLength(1);
    expect(h.upserts[0]?.opcoes).toEqual({ onConflict: "chave" });
    expect(h.upserts[0]?.linhas).toEqual([
      expect.objectContaining({ chave: "RECADOS_GERAL", valor: "ligado", eh_segredo: false, semeado_do_env: false, updated_by: "u1" }),
      expect.objectContaining({ chave: "RECADOS_AVISOS", valor: "desligado" }),
    ]);
  });

  it("banco que recusa → `false`", async () => {
    h.resposta.error = { message: "check violation" };
    expect(await gravarLinhasDaInstalacao({ RECADOS_GERAL: "ligado" }, null)).toBe(false);
  });
});
