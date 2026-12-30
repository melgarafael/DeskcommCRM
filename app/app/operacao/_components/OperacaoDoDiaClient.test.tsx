import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import type { OperacaoDoDia } from "@/lib/operacao/tipos";

import { OperacaoDoDiaClient } from "./OperacaoDoDiaClient";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiClient: api }));

const emptyCounts = { whatsapp: 0, instagram: 0, outros: 0, total: 0 };
const initial: OperacaoDoDia = {
  versao: 1,
  dia: "2026-12-26",
  fuso: "UTC",
  inicio: "2026-12-26T00:00:00Z",
  fim: "2026-12-27T00:00:00Z",
  lido_em: "2026-12-26T18:00:00Z",
  tags: { produto: "produto", projeto: "projeto", reclamacao: "reclamacao", urgente: "urgente" },
  contadores: { novas: emptyCounts, com_entrada: emptyCounts },
  aguardando: [],
  projetos: [],
  reclamacoes: [],
  produtos: [],
  funil: { ganhos: [], perdidos: [], em_proposta: [], mudaram_de_etapa: 0 },
  falhas: { mensagens: [], execucoes_da_ia: [], canais: [], avisos: [] },
  truncado: [],
};

it("opens the saved report after the operator changes the selected day", async () => {
  const request = Promise.withResolvers<{ data: { id: string; dia: string } }>();
  api.get.mockResolvedValue({ data: initial });
  api.post.mockReturnValue(request.promise);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <OperacaoDoDiaClient inicial={initial} hoje="2026-12-28" podeGerar />
    </QueryClientProvider>,
  );

  const date = screen.getByLabelText("Dia");
  fireEvent.click(screen.getByRole("button", { name: "Gerar relatório agora" }));
  fireEvent.change(date, { target: { value: "2026-12-27" } });
  expect(date).toHaveValue("2026-12-27");
  expect(api.post).toHaveBeenCalledWith("/api/v1/operacao/relatorios", { dia: initial.dia });
  await act(async () => request.resolve({ data: { id: "report", dia: initial.dia } }));

  const report = screen.getByRole("link", { name: /Abrir relatório/ });
  expect(report).toHaveAttribute("href", "/app/operacao/relatorios/2026-12-26");
  expect(report).toHaveTextContent("2026-12-26");
  fireEvent.change(date, { target: { value: "2026-12-28" } });
  expect(report).toHaveAttribute("href", "/app/operacao/relatorios/2026-12-26");
});
