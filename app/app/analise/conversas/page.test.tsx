import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { currentPeriod, previousPeriod } = vi.hoisted(() => ({
  currentPeriod: vi.fn(),
  previousPeriod: vi.fn(),
}));

vi.mock("@/lib/auth/server", () => ({
  requireAuth: async () => ({ idioma: "pt-BR" }),
  resolveActiveOrg: async () => ({ orgId: "org-1", role: "manager", timezone: "UTC", currency: "BRL" }),
}));

vi.mock("@/lib/relatorios/conversas-e-vendas", () => ({
  origens: ["meta", "google", "outras", "sem_origem"],
  consultarConversasEVendas: currentPeriod,
  consultarConversasAnteriores: previousPeriod,
}));

import ConversasEVendasPage from "./page";

async function openReport() {
  render(await ConversasEVendasPage({
    searchParams: Promise.resolve({ de: "2026-11-10", ate: "2026-11-10", origem: "google" }),
  }));
}

beforeEach(() => {
  currentPeriod.mockReset().mockResolvedValue({
    linhas: [{
      dia: "2026-11-10",
      origem: "google",
      conversas: 6,
      contatos: 4,
      em_negociacao: 3,
      convertidos: 2,
      vendas: 2,
      valor_centavos: 25_000,
    }],
    semValor: 0,
    outraMoeda: 0,
  });
  previousPeriod.mockReset().mockResolvedValue([
    { origem: "google", conversas: 3 },
    { origem: "meta", conversas: 9 },
  ]);
});

afterEach(cleanup);

describe("Conversations and sales reporting", () => {
  it("keeps the current report and export when the previous period times out", async () => {
    previousPeriod.mockRejectedValueOnce(new Error("statement timeout"));

    await openReport();

    const overview = screen.getByRole("heading", { name: "Visão geral das conversas" }).closest("section");
    expect(overview).toHaveTextContent("6");
    expect(overview).toHaveTextContent("Comparação com o período anterior indisponível.");
    expect(screen.queryByRole("alert")).toBeNull();
    const csv = screen.getByRole("link", { name: "Baixar CSV" }).getAttribute("href")!;
    expect(decodeURIComponent(csv)).toContain("2026-11-10;Google Ads;6;4;3;2;2;25000;BRL");
  });

  it("compares only the selected source when both periods load", async () => {
    await openReport();

    expect(screen.getByText("100% em relação ao período anterior")).toBeInTheDocument();
    expect(screen.queryByText("Comparação com o período anterior indisponível.")).toBeNull();
  });

  it("omits the comparison when the previous count is zero", async () => {
    previousPeriod.mockResolvedValueOnce([]);

    await openReport();

    expect(screen.getByRole("link", { name: "Baixar CSV" })).toBeInTheDocument();
    expect(screen.queryByText(/período anterior/)).toBeNull();
  });

  it("shows the report error when the selected period fails", async () => {
    currentPeriod.mockRejectedValueOnce(new Error("statement timeout"));

    await openReport();

    expect(screen.getByRole("alert")).toHaveTextContent("Não foi possível carregar os dados.");
    expect(screen.queryByRole("link", { name: "Baixar CSV" })).toBeNull();
  });
});
