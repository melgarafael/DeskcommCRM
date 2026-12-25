import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { apiClient } from "@/lib/api/client";
import { RevisaoDaTarefa } from "./RevisaoDaTarefa";
vi.mock("@/hooks/auth/AuthProvider", () => ({ useUser: () => ({ id: "gestor" }) }));
vi.mock("@/hooks/inbox/useAssignableMembers", () => ({
  useAssignableMembers: () => ({ isSuccess: true, data: [] }),
}));
vi.mock("@/lib/api/client", () => ({ apiClient: { post: vi.fn(), get: vi.fn() } }));
beforeEach(() => {
  vi.resetAllMocks();
  HTMLElement.prototype.scrollIntoView ??= () => {};
});
afterEach(cleanup);
function revisar() {
  const concluir = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RevisaoDaTarefa
        proposta={{
          title: "Retornar ligação",
          description: "Conferir orçamento",
          hora: "14:30",
          prazo: "2026-12-15",
          para_mim: true,
        }}
        chave="chave-da-previa"
        organizacao="org"
        usuario="gestor"
        concluir={concluir}
      />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Revisar tarefa" }));
  expect(screen.getByLabelText("Horário")).toHaveValue("14:30");
  expect(apiClient.post).not.toHaveBeenCalled();
  return concluir;
}
it("cancelar a revisão não cria a tarefa", () => {
  const concluir = revisar();
  fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
  expect(concluir).toHaveBeenCalledWith("Revisão cancelada.", false);
  expect(apiClient.post).not.toHaveBeenCalled();
});
it.each([true, false])(
  "salva os campos revisados uma vez e trata a releitura disponível=%s",
  async (disponivel) => {
    const concluir = revisar();
    vi.mocked(apiClient.post).mockResolvedValue({ data: { task: { id: "criada" } } });
    if (disponivel)
      vi.mocked(apiClient.get).mockResolvedValue({
        data: { tasks: [{ id: "criada", organization_id: "org", title: "Título relido" }] },
      });
    else vi.mocked(apiClient.get).mockRejectedValue(new Error("Sem rede"));
    fireEvent.change(screen.getByLabelText("O que precisa ser feito"), {
      target: { value: "Conferir retorno" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() =>
      expect(concluir).toHaveBeenCalledWith(
        expect.stringContaining(disponivel ? "Título relido" : "Confira os dados na lista"),
        true,
      ),
    );
    expect(apiClient.post).toHaveBeenCalledExactlyOnceWith(
      "/api/v1/assistente-gerencial/tarefa",
      expect.objectContaining({ title: "Conferir retorno", assigned_to: "gestor" }),
      expect.objectContaining({ idempotencyKey: "chave-da-previa" }),
    );
    expect(apiClient.get).toHaveBeenCalledExactlyOnceWith("/api/v1/tasks?id=criada");
  },
);
