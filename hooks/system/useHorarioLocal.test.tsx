// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";

import { useHorarioLocal } from "./useHorarioLocal";

const estado = vi.hoisted(() => ({ idioma: "pt-BR" as string }));

// O idioma e o tradutor reais (dicionário + JSONs), sem o provedor de contexto.
vi.mock("@/lib/i18n/IdiomaProvider", async () => {
  const { traduzir: traduzirDeVerdade } = await import("@/lib/i18n/dicionario");
  return {
    useIdioma: () => estado.idioma,
    useT: () => (texto: string) => traduzirDeVerdade(texto, estado.idioma as Idioma),
  };
});

const TZ_ORIGINAL = process.env.TZ;
// 18/12/2026 15:18 UTC = 12:18 em São Paulo.
const INSTANTE = "2026-12-18T15:18:00.000Z";

function formatar(idioma: string, iso: string | null | undefined = INSTANTE): string {
  estado.idioma = idioma;
  const { result } = renderHook(() => useHorarioLocal());
  return result.current(iso);
}

beforeEach(() => {
  process.env.TZ = "America/Sao_Paulo";
});
afterEach(() => {
  if (TZ_ORIGINAL === undefined) delete process.env.TZ;
  else process.env.TZ = TZ_ORIGINAL;
  estado.idioma = "pt-BR";
});

describe("useHorarioLocal", () => {
  it("pt-BR: '{data} às {hora} ({fuso})' no fuso de quem lê", () => {
    expect(formatar("pt-BR")).toMatch(/^18\/12\/2026 às 12:18 \((BRT|GMT-3)\)$/);
  });

  it("es, en e fr usam a palavra do idioma entre a data e a hora", () => {
    expect(formatar("es")).toMatch(/^18\/12\/2026 a las 12:18 \(.+\)$/);
    expect(formatar("en")).toMatch(/^12\/18\/2026 at 12:18 PM \(.+\)$/);
    expect(formatar("fr")).toMatch(/^18\/12\/2026 à 12:18 \(.+\)$/);
  });

  it("segue o fuso do navegador, não o da instalação", () => {
    process.env.TZ = "Asia/Kolkata";
    expect(formatar("pt-BR")).toMatch(/^18\/12\/2026 às 20:48 \(.+\)$/);
  });

  it("vazio, nulo e data inválida devolvem vazio, nunca 'Invalid Date'", () => {
    expect(formatar("pt-BR", "")).toBe("");
    expect(formatar("pt-BR", null)).toBe("");
    expect(formatar("pt-BR", "não é data")).toBe("");
  });

  it("o modelo existe no dicionário de cada idioma", () => {
    expect(traduzir("{data} às {hora} ({fuso})", "es")).toBe("{data} a las {hora} ({fuso})");
  });
});
