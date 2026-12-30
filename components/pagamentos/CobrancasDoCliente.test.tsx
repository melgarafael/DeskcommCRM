// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ get: vi.fn(), ligados: ["link_de_pagamento"] as string[] }));
vi.mock("@/lib/api/client", () => ({ apiClient: { get: h.get } }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/auth/AuthProvider", () => ({ useModulosLigados: () => h.ligados }));

import { CobrancasDoCliente } from "./CobrancasDoCliente";

const montar = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <CobrancasDoCliente contactId="c-1" />
    </QueryClientProvider>,
  );
afterEach(() => {
  cleanup();
  h.get.mockReset();
  h.ligados = ["link_de_pagamento"];
});

it("mostra as cobranças deste contato, com valor, situação e link", async () => {
  h.get.mockResolvedValue({ data: [{ id: "p-1", valor_cents: 4_500, moeda: "BRL", status: "paga", descricao: "Retorno", vence_em: "2026-12-29", teste: false }] });
  montar();
  expect((await screen.findByRole("link")).getAttribute("href")).toBe("/app/pagamentos?cobranca=p-1");
  expect(screen.getByText("Paga")).toBeTruthy();
  expect(h.get).toHaveBeenCalledWith("/api/v1/pagamentos/cobrancas?contact_id=c-1&limit=10");
});

it("módulo desligado: nem pergunta ao servidor", () => {
  h.ligados = [];
  expect(montar().container.innerHTML).toBe("");
  expect(h.get).not.toHaveBeenCalled();
});

it("leitura que falha diz que falhou, em vez de parecer que não há cobrança", async () => {
  h.get.mockRejectedValue(new Error("fora"));
  montar();
  expect(await screen.findByText("Não consegui ler as cobranças.")).toBeTruthy();
});
