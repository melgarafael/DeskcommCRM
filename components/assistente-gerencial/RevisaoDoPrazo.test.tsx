import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { apiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/types";
import { RevisaoDoPrazo } from "./RevisaoDoPrazo";
vi.mock("@/lib/api/client", () => ({ apiClient: { patch: vi.fn(), get: vi.fn() } }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (v: string) => v }));
beforeEach(() => vi.resetAllMocks());
afterEach(cleanup);
const proposta = {
  id: "id",
  titulo: "Ligar",
  versao: "v1",
  anterior: "2040-03-04T12:00:00Z",
  dia: "2040-03-05",
  hora: "16:00",
};
const novo = new Date("2040-03-05T16:00:00").toISOString();
const salva = {
  id: "id",
  organization_id: "empresa",
  assigned_to: "gestor",
  title: "Ligar",
  status: "pending",
  updated_at: "v2",
  due_date: novo,
};
function revisar() {
  const concluir = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RevisaoDoPrazo
        proposta={proposta}
        organizacao="empresa"
        usuario="gestor"
        concluir={concluir}
      />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Revisar prazo" }));
  return concluir;
}
const confirmar = () => screen.getByRole("button", { name: "Confirmar novo prazo" });
it("mostra título e dois horários e cancela sem gravar", () => {
  const concluir = revisar();
  expect(screen.getByRole("dialog")).toHaveTextContent("Ligar");
  expect(screen.getByText("Prazo atual").nextElementSibling).toHaveTextContent(/2040/);
  expect(screen.getByText("Novo prazo").nextElementSibling).toHaveTextContent(/16:00/);
  fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
  expect(concluir).toHaveBeenCalledWith("Revisão cancelada.", false);
  expect(apiClient.patch).not.toHaveBeenCalled();
});
it.each([
  [true, salva, "Novo prazo salvo e conferido"],
  [false, salva, "se foi esta solicitação"],
  [true, { ...salva, updated_at: "v3" }, "se foi esta solicitação"],
  [true, { ...salva, assigned_to: "outro" }, "Não consegui confirmar o prazo atual"],
  [true, { ...salva, due_date: proposta.anterior }, "Não consegui confirmar o prazo atual"],
  [false, null, "Não consegui confirmar a alteração"],
] as const)(
  "confere a versão e o prazo sem repetir a escrita: %s %j",
  async (responde, tarefa, mensagem) => {
    const concluir = revisar();
    if (responde)
      vi.mocked(apiClient.patch).mockResolvedValueOnce({ data: { id: "id", versao: "v2" } });
    else
      vi.mocked(apiClient.patch).mockRejectedValueOnce(new DOMException("Demora", "TimeoutError"));
    if (tarefa) vi.mocked(apiClient.get).mockResolvedValueOnce({ data: { tasks: [tarefa] } });
    else vi.mocked(apiClient.get).mockRejectedValueOnce(new Error("rede"));
    const botao = confirmar();
    fireEvent.click(botao);
    fireEvent.click(botao);
    await waitFor(() =>
      expect(concluir).toHaveBeenCalledExactlyOnceWith(
        expect.stringContaining(mensagem),
        true,
        "Ligar",
      ),
    );
    expect(apiClient.patch).toHaveBeenCalledExactlyOnceWith(
      "/api/v1/assistente-gerencial/tarefa",
      { id: "id", anterior: proposta.anterior, versao: "v1", novo },
      expect.objectContaining({
        headers: { "x-assistente-empresa": "empresa", "x-assistente-usuario": "gestor" },
      }),
    );
    expect(apiClient.get).toHaveBeenCalledExactlyOnceWith("/api/v1/tasks?id=id&assigned_to=me");
  },
);
it("um conflito exige nova revisão", async () => {
  const concluir = revisar();
  vi.mocked(apiClient.patch).mockRejectedValueOnce(
    new ApiError(409, "conflict", undefined, "req", "Peça nova revisão"),
  );
  fireEvent.click(confirmar());
  await waitFor(() => expect(concluir).toHaveBeenCalledWith("Peça nova revisão", true));
  expect(apiClient.get).not.toHaveBeenCalled();
});
