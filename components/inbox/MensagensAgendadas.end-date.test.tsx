import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { apiClient } from "@/lib/api/client";
import { MensagensAgendadasBotao } from "./MensagensAgendadas";

vi.mock("@/lib/api/client", () => ({ apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn() } }));

const series = {
  id: "series",
  body: "Reminder",
  scheduled_at: "2099-01-02T09:00:00Z",
  status: "agendada",
  se_desconectado: "esperar",
  recorrencia: "diaria",
  inicio_local: "2099-01-02T09:00",
  termino_local: "2099-01-05T08:30",
  tz: "UTC",
};

afterEach(() => { vi.clearAllMocks(); });

async function openEditor(edit = false) {
  vi.mocked(apiClient.get).mockResolvedValue({ data: edit ? [series] : [] });
  vi.mocked(apiClient.patch).mockResolvedValue({ data: {} });
  vi.mocked(apiClient.post).mockResolvedValue({ data: {} });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MensagensAgendadasBotao conversationId="chat" aberto onAbertoChange={vi.fn()} />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: edit ? "Editar agendamento" : "Adicionar" }));
}

function change(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

it("requires the requested end date before creating a repeating message", async () => {
  await openEditor();
  change("Mensagem", "Reminder");
  change("Data", "2099-01-02");
  change("Hora", "09:00");
  change("Recorrência", "diaria");
  fireEvent.click(screen.getByLabelText("Definir data de término"));
  const create = screen.getByRole("button", { name: "Criar" });
  fireEvent.click(create);
  expect(apiClient.post).not.toHaveBeenCalled();
  change("Campo de data final", "2099-01-05");
  fireEvent.click(create);
  await waitFor(() => expect(apiClient.post).toHaveBeenCalledWith(
    "/api/v1/mensagens-agendadas",
    expect.objectContaining({ termino_local: "2099-01-05T23:59" }),
  ));
});

it("requires an explicit opt-out to remove a series end date", async () => {
  await openEditor(true);
  change("Campo de data final", "");
  const save = screen.getByRole("button", { name: "Salvar" });
  fireEvent.click(save);
  expect(apiClient.patch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByLabelText("Definir data de término"));
  fireEvent.click(save);
  await waitFor(() => expect(apiClient.patch).toHaveBeenCalledWith(
    "/api/v1/mensagens-agendadas/series",
    expect.objectContaining({ termino_local: null }),
  ));
});

it("keeps the original cutoff time when editing just the text", async () => {
  await openEditor(true);
  change("Mensagem", "Updated reminder");
  fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
  expect(apiClient.patch).toHaveBeenCalledWith(
    "/api/v1/mensagens-agendadas/series",
    expect.objectContaining({ termino_local: series.termino_local }),
  );
});

it("drops the hidden cutoff after switching to a one-time send", async () => {
  await openEditor(true);
  change("Recorrência", "nenhuma");
  change("Data", "2099-01-10");
  fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
  expect(apiClient.patch).toHaveBeenCalledWith(
    "/api/v1/mensagens-agendadas/series",
    expect.objectContaining({ recorrencia: "nenhuma", termino_local: null }),
  );
});
