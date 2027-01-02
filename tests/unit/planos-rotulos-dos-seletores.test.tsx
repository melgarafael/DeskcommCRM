/**
 * Tarefas › Planos: "Prioridade" e "Atribuir a" nomeiam o seletor do próprio passo.
 *
 * Os dois nomes ficavam soltos acima do seletor: clicar neles não levava a
 * lugar nenhum, e o leitor de tela não dizia qual seletor era qual. O plano
 * daqui tem DOIS passos de propósito: com um `id` fixo, os dois nomes
 * apontariam para o seletor do primeiro.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("@/lib/api/client", () => ({
  apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), del: vi.fn() },
}));
vi.mock("@/hooks/inbox/useAssignableMembers", () => ({
  useAssignableMembers: () => ({ data: [{ user_id: "u1", full_name: "Ana", email: "ana@exemplo.com" }] }),
}));

import { apiClient } from "@/lib/api/client";
import { PlanosDeTarefa } from "@/app/app/tasks/planos/_client";

const passo = { descricao: null, vence_em_dias: 1 };
const plano = {
  id: "a",
  nome: "Plano A",
  descricao: null,
  passos: [
    { ...passo, ordem: 1, titulo: "Ligar", prioridade: "low", atribuir_a: "dono_do_lead" },
    { ...passo, ordem: 2, titulo: "Cobrar", prioridade: "high", atribuir_a: { usuario_id: "u1" } },
  ],
};

beforeEach(() => {
  vi.mocked(apiClient.get).mockReset();
  // A tela também busca os funis, e deles espera uma lista.
  vi.mocked(apiClient.get).mockImplementation(
    async (url) => ({ data: url.includes("task-plans") ? { planos: [plano] } : [] }) as never,
  );
});
afterEach(() => cleanup());

describe("Tarefas › Planos liga cada nome ao seletor do seu passo", () => {
  it.each([
    ["Prioridade", ["Baixa", "Alta"]],
    ["Atribuir a", ["Dono do negócio", "Ana"]],
  ])("%s", async (rotulo, valores) => {
    const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={cliente}>
        <PlanosDeTarefa />
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Editar" }));

    const seletores = screen.getAllByLabelText(rotulo);
    expect(seletores.map((s) => s.getAttribute("role"))).toEqual(["combobox", "combobox"]);
    expect(seletores.map((s) => s.textContent)).toEqual(valores);
  });
});
