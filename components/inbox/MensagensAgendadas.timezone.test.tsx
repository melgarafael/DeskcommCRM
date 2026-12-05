import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { apiClient } from "@/lib/api/client";
import {
  editarAgendamentoSchema,
  proximoScheduledAtDaEdicao,
  regraDoCorpo,
} from "@/lib/agendamento-mensagem/schema";
import { MensagensAgendadasBotao } from "./MensagensAgendadas";

vi.mock("@/lib/api/client", () => ({ apiClient: { get: vi.fn(), patch: vi.fn() } }));

const now = new Date("2030-01-10T10:00:00Z");
const pending = {
  id: "schedule", title: null, body: "Initial text", scheduled_at: "2030-01-10T14:00:00.000Z",
  status: "agendada", mensagem: null, motivo: null, se_desconectado: "esperar",
  inicio_local: "2030-01-10T09:00", tz: "America/New_York", recorrencia: "nenhuma",
};

beforeEach(() => {
  vi.stubEnv("TZ", "Europe/Lisbon");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  vi.clearAllMocks();
});

async function editText(row: object, newTime?: string) {
  vi.mocked(apiClient.get).mockResolvedValue({ data: [row] });
  vi.mocked(apiClient.patch).mockResolvedValue({ data: {} });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MensagensAgendadasBotao conversationId="conversation" aberto onAbertoChange={vi.fn()} />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Editar agendamento" }));
  if (newTime) {
    const hour = screen.getByLabelText("Hora");
    expect(hour).toHaveAccessibleDescription("Fuso horário: America/New_York");
    fireEvent.change(hour, { target: { value: newTime } });
  }
  fireEvent.change(screen.getByLabelText("Mensagem"), { target: { value: "Updated text" } });
  fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
  await waitFor(() => expect(apiClient.patch).toHaveBeenCalledTimes(1));
  const edit = editarAgendamentoSchema.parse(vi.mocked(apiClient.patch).mock.calls[0]![1]);
  expect(edit.body).toBe("Updated text");
  return edit;
}

it("keeps the next occurrence of a New York series when a Lisbon operator edits the text", async () => {
  const edit = await editText({ ...pending, recorrencia: "diaria", inicio_local: "2029-12-01T09:00" });
  expect(proximoScheduledAtDaEdicao(regraDoCorpo(edit), now)).toEqual({ ok: true, scheduledAt: pending.scheduled_at });
  expect(edit.tz).toBe("America/New_York");
});

it("allows editing a one-off that is still in the future in its saved time zone", async () => {
  const edit = await editText(pending);
  expect(proximoScheduledAtDaEdicao(regraDoCorpo(edit), now)).toEqual({ ok: true, scheduledAt: pending.scheduled_at });
});

it("preserves the instant of a legacy row without a wall-clock anchor", async () => {
  const edit = await editText({ ...pending, inicio_local: null, tz: "UTC" });
  expect(proximoScheduledAtDaEdicao(regraDoCorpo(edit), now)).toEqual({ ok: true, scheduledAt: pending.scheduled_at });
});

it("interprets an explicit time change in the zone displayed next to the field", async () => {
  const edit = await editText(pending, "15:20");
  expect(proximoScheduledAtDaEdicao(regraDoCorpo(edit), now)).toEqual({
    ok: true,
    scheduledAt: "2030-01-10T20:20:00.000Z",
  });
});
