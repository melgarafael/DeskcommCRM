import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { currentPeriod, previousPeriod, funnel } = vi.hoisted(() => ({
  currentPeriod: vi.fn(),
  previousPeriod: vi.fn(),
  funnel: vi.fn(),
}));

vi.mock("@/lib/auth/server", () => ({
  requireAuth: async () => ({ idioma: "pt-BR" }),
  resolveActiveOrg: async () => ({ orgId: "org-1", role: "manager", timezone: "UTC", currency: "BRL" }),
}));

vi.mock("@/lib/relatorios/conversas-e-vendas", () => ({
  origens: ["meta", "google", "outras", "sem_origem"],
  consultarConversasEVendas: currentPeriod,
  consultarConversasAnteriores: previousPeriod,
  consultarFunilDasConversas: funnel,
}));

import ConversasEVendasPage from "./page";

async function openReport(extra: Record<string, string | string[]> = {}) {
  render(await ConversasEVendasPage({
    searchParams: Promise.resolve({ de: "2026-11-10", ate: "2026-11-10", origem: "google", ...extra }),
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
  funnel.mockReset().mockResolvedValue({
    funis: [{ id: "f1", nome: "Comercial" }, { id: "f2", nome: "Pós-venda" }],
    selecionado: "f1",
    etapas: [
      { id: "e1", nome: "Novo contato", total: 3 },
      { id: "e2", nome: "Proposta enviada", total: 1 },
      { id: "e3", nome: "Fechado", total: 0 },
    ],
  });
});

const funnelCard = () =>
  screen.getByRole("heading", { name: "Funil da jornada de compra" }).closest("section")!;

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

  it("shows the stages of the organization's own pipeline, in order", async () => {
    await openReport();

    const stages = within(funnelCard()).getAllByRole("listitem").map((item) => item.textContent);
    expect(stages).toEqual(["Novo contato3 · 75%", "Proposta enviada1 · 25%", "Fechado0 · 0%"]);
    expect(funnelCard()).toHaveTextContent("Comercial · 4 negócio(s)");
    expect(screen.queryByText("Contatos com negócio")).toBeNull();
  });

  it("offers the pipeline choice and passes it to the query with the source", async () => {
    funnel.mockResolvedValueOnce({
      funis: [{ id: "f1", nome: "Comercial" }, { id: "f2", nome: "Pós-venda" }], selecionado: "f2", etapas: [],
    });
    await openReport({ funil: "f2" });

    expect(funnel).toHaveBeenCalledWith("org-1", expect.anything(), "google", "f2");
    expect(screen.getByRole("combobox", { name: "Funil" })).toHaveValue("f2");
    expect(funnelCard()).toHaveTextContent("Nenhuma etapa configurada em Funis.");
  });

  it("hides the pipeline choice when there is only one", async () => {
    funnel.mockResolvedValueOnce({ funis: [{ id: "f1", nome: "Comercial" }], selecionado: "f1", etapas: [] });
    await openReport();

    expect(screen.queryByRole("combobox", { name: "Funil" })).toBeNull();
  });

  it("ignores a repeated pipeline parameter without dropping the period", async () => {
    await openReport({ funil: ["f1", "f2"] });

    expect(funnel).toHaveBeenCalledWith("org-1", expect.anything(), "google", "");
    expect(screen.queryByText("Período inválido. Exibindo o mês atual.")).toBeNull();
  });

  it("keeps the rest of the report when the pipeline fails", async () => {
    funnel.mockRejectedValueOnce(new Error("statement timeout"));
    await openReport();

    expect(funnelCard()).toHaveTextContent("Não foi possível carregar o funil.");
    expect(screen.getByRole("link", { name: "Baixar CSV" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows the report error when the selected period fails", async () => {
    currentPeriod.mockRejectedValueOnce(new Error("statement timeout"));

    await openReport();

    expect(screen.getByRole("alert")).toHaveTextContent("Não foi possível carregar os dados.");
    expect(screen.queryByRole("link", { name: "Baixar CSV" })).toBeNull();
  });
});
