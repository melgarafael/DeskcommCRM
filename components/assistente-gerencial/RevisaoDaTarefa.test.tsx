import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/types";
import { apiClient } from "@/lib/api/client";
import { RevisaoDaTarefa } from "./RevisaoDaTarefa";
vi.mock("@/hooks/i18n/useLocaleDeData", () => ({ useTagDeIdioma: () => "es-ES" }));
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
const ana = { contact_id: "a", contato: "Ana", lead_id: "a1", negocio: "Plano anual" };
const outra = { contact_id: "b", contato: "Ana", lead_id: "b2", negocio: "Plano mensal" };
function revisar(comVinculo = false) {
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
          opcoes: comVinculo ? [ana, outra] : undefined,
        }}
        chave="chave-da-previa"
        organizacao="org"
        usuario="gestor"
        concluir={concluir}
      />
    </QueryClientProvider>,
  );
  if (comVinculo) {
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "Ana · Plano anual" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Ana · Plano mensal" }));
    expect(screen.getByRole("dialog")).toHaveTextContent("Ana · Plano mensal");
  } else fireEvent.click(screen.getByRole("button", { name: "Revisar tarefa" }));
  expect(screen.getByLabelText("Horário")).toHaveValue("14:30");
  expect(apiClient.post).not.toHaveBeenCalled();
  return concluir;
}
it.each([true, false])(
  "só confirma o vínculo escolhido entre homônimos se coincidir com a releitura: %s",
  async (confere) => {
    const concluir = revisar(true);
    vi.mocked(apiClient.post).mockResolvedValue({ data: { task: { id: "criada" } } });
    vi.mocked(apiClient.get).mockResolvedValue({
      data: {
        tasks: [
          {
            organization_id: "org",
            id: "criada",
            title: "Ligar",
            contact_id: confere ? "b" : "a",
            lead_id: "b2",
            lead: { id: "b2", contact_id: "b", title: "Plano mensal" },
          },
        ],
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(concluir).toHaveBeenCalledTimes(1));
    expect(vi.mocked(apiClient.post).mock.calls[0]?.[1]).toMatchObject({
      contact_id: "b",
      lead_id: "b2",
      vinculo: outra,
    });
    if (confere)
      expect(concluir).toHaveBeenCalledWith(
        expect.stringContaining("conferida"),
        true,
        "Ana · Plano mensal",
      );
    else
      expect(concluir).toHaveBeenCalledWith(
        expect.stringContaining("vínculo não foi confirmado"),
        true,
      );
  },
);
it("se a confirmação demora, mantém o formulário e repete com a chave original", async () => {
  const concluir = revisar(true);
  vi.mocked(apiClient.post)
    .mockRejectedValueOnce(new DOMException("Demora", "TimeoutError"))
    .mockResolvedValueOnce({ data: { task: { id: "criada" } } });
  vi.mocked(apiClient.get).mockResolvedValue({ data: { tasks: [] } });
  fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
  await screen.findByText(/A confirmação não chegou/);
  expect(concluir).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
  await waitFor(() => expect(concluir).toHaveBeenCalledTimes(1));
  const [primeira, segunda] = vi.mocked(apiClient.post).mock.calls;
  expect(segunda).toEqual(primeira);
});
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

it("orienta a conferir a lista se a resposta se perdeu e o pedido mudou", async () => {
  const concluir = revisar();
  vi.mocked(apiClient.post)
    .mockRejectedValueOnce(new DOMException("Demora", "TimeoutError"))
    .mockRejectedValueOnce(new ApiError(409, "idempotency_conflict", undefined, "revisao"));
  const salvar = () => fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
  salvar();
  await screen.findByText(/A confirmação não chegou/);
  fireEvent.change(screen.getByLabelText("O que precisa ser feito"), {
    target: { value: "Retornar em outro horário" },
  });
  salvar();
  await screen.findByText(/Confira a lista de tarefas antes de fazer outro pedido/);
  expect(concluir).not.toHaveBeenCalled();
  expect(apiClient.post).toHaveBeenCalledTimes(2);
  for (const chamada of vi.mocked(apiClient.post).mock.calls) {
    expect(chamada[2]?.idempotencyKey).toBe("chave-da-previa");
  }
});

it("mostra no recibo a data no idioma do painel", async () => {
  const concluir = revisar();
  const due_date = "2027-02-17T13:15:00Z";
  const task = { id: "criada", organization_id: "org", due_date, title: "Ligar" };
  vi.mocked(apiClient.post).mockResolvedValue({ data: { task } });
  vi.mocked(apiClient.get).mockResolvedValue({ data: { tasks: [task] } });
  fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
  await waitFor(() =>
    expect(concluir).toHaveBeenCalledWith(
      expect.stringContaining(new Date(due_date).toLocaleString("es-ES")),
      true,
    ),
  );
});
