import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, expect, it, vi } from "vitest";

import type { EdicaoDaTarefa, RegraDeRecorrencia, Tarefa } from "@/lib/tarefas/tipos";

import { FormularioDeTarefa } from "./FormularioDeTarefa";

vi.mock("@/hooks/auth/AuthProvider", () => ({ useUser: () => ({ id: "operator" }) }));
vi.mock("@/hooks/inbox/useAssignableMembers", () => ({
  useAssignableMembers: () => ({ isSuccess: true, data: [] }),
}));

beforeAll(() => {
  HTMLElement.prototype.scrollIntoView ??= () => {};
  HTMLElement.prototype.hasPointerCapture ??= () => false;
});

function existingTask(rule: RegraDeRecorrencia | null): Tarefa {
  const localDeadline = new Date(2026, 10, 16, 12).toISOString();
  return {
    id: "task",
    organization_id: "org",
    title: "Call back",
    description: null,
    due_date: localDeadline,
    priority: "medium",
    status: "pending",
    lead_id: null,
    contact_id: null,
    demanda_id: null,
    assigned_to: null,
    created_by: null,
    recurrence: rule,
    created_at: localDeadline,
    updated_at: localDeadline,
  };
}

function editTask(rule: RegraDeRecorrencia | null, overrides: Partial<Tarefa> = {}) {
  const save = vi.fn<(task: EdicaoDaTarefa) => Promise<void>>().mockResolvedValue(undefined);
  render(
    <FormularioDeTarefa
      aberto
      tarefa={{ ...existingTask(rule), ...overrides }}
      aoSalvar={save}
      aoEditar={(_, patch) => save(patch)}
      aoMudarAbertura={vi.fn()}
    />,
  );
  return save;
}

const monthly: RegraDeRecorrencia = {
  tipo: "mensal",
  dias: [],
  dia_do_mes: 16,
  hora: 9,
  ativa: true,
};
async function submit() {
  await userEvent.click(screen.getByRole("button", { name: "Salvar" }));
}

async function saveFromPanel(task: Tarefa | null) {
  const save = vi.fn<(task: EdicaoDaTarefa) => Promise<void>>().mockResolvedValue(undefined);
  render(
    <FormularioDeTarefa
      aberto
      tarefa={task}
      leadId="deal"
      aoEditar={(_, patch) => save(patch)}
      contactId="contact"
      demandaId="request"
      aoSalvar={save}
      aoMudarAbertura={vi.fn()}
    />,
  );
  fireEvent.change(screen.getByLabelText("O que precisa ser feito"), {
    target: { value: "Return call" },
  });
  await submit();
  expect(save).toHaveBeenCalledTimes(1);
  return save.mock.calls[0]?.[0];
}

it.each([
  { lead_id: null, contact_id: "contact" },
  { lead_id: "deal", contact_id: null },
])("keeps panel defaults out of the edit payload for %o", async (links) => {
  const patch = await saveFromPanel({ ...existingTask(null), ...links });
  expect(patch).toHaveProperty("title", "Return call");
  expect(patch).not.toHaveProperty("lead_id");
  expect(patch).not.toHaveProperty("contact_id");
  expect(patch).not.toHaveProperty("demanda_id");
});

it("links a new task to the panel's deal, contact, and request", async () => {
  expect(await saveFromPanel(null)).toMatchObject({
    lead_id: "deal",
    contact_id: "contact",
    demanda_id: "request",
  });
});

it.each([true, false])(
  "preserves an untouched series when editing a title (active: %s)",
  async (active) => {
    const save = editTask({ ...monthly, ativa: active });
    expect(screen.getByLabelText("Horário")).toHaveValue("12:00");
    fireEvent.change(screen.getByLabelText("O que precisa ser feito"), {
      target: { value: "Return call" },
    });
    await submit();
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0]?.[0]).toHaveProperty("title", "Return call");
    expect(save.mock.calls[0]?.[0]).not.toHaveProperty("recurrence");
  },
);

it("preserves the stored organization hour when only the monthly day changes", async () => {
  const save = editTask(monthly);
  fireEvent.change(screen.getByLabelText("Dia do mês"), { target: { value: "19" } });
  await submit();
  expect(save.mock.calls[0]?.[0].recurrence).toEqual({ ...monthly, dia_do_mes: 19 });
});

it("uses an explicitly edited hour for the series", async () => {
  const save = editTask(monthly);
  fireEvent.change(screen.getByLabelText("Horário"), { target: { value: "14:00" } });
  await submit();
  expect(save.mock.calls[0]?.[0].recurrence).toEqual({ ...monthly, hora: 14 });
});

async function chooseFrequency(option: string) {
  const select = screen.getByRole("combobox", { name: "Repetir" });
  fireEvent.keyDown(select, { key: "Enter" });
  await userEvent.click(await screen.findByRole("option", { name: option }));
}

it("turns off an active series when requested", async () => {
  const save = editTask(monthly);
  await chooseFrequency("Não repete");
  await submit();
  expect(save.mock.calls[0]?.[0].recurrence).toBeNull();
});

it("adds a daily series to a one-off task using its displayed hour", async () => {
  const save = editTask(null);
  await chooseFrequency("Diária");
  await submit();
  expect(save.mock.calls[0]?.[0].recurrence).toEqual({
    tipo: "diaria",
    dias: [],
    dia_do_mes: null,
    hora: 12,
    ativa: true,
  });
});

it("does not reopen a task completed elsewhere or round its deadline on a title edit", async () => {
  const patch = await saveFromPanel({
    ...existingTask(null),
    due_date: "2026-12-16T14:35:45.321Z",
    description: "Call after lunch",
  });
  expect(patch).toEqual({ title: "Return call" });
});

it("allows clearing details and the deadline without overwriting a newer title", async () => {
  const save = editTask(null, { description: "Call after lunch" });
  fireEvent.change(screen.getByLabelText("Detalhes"), { target: { value: "" } });
  fireEvent.change(screen.getByLabelText("Prazo"), { target: { value: "" } });
  await submit();
  expect(save).toHaveBeenCalledWith({ description: null, due_date: null });
});

it("saves deliberate changes to status, priority and the local time", async () => {
  const save = editTask(null);
  for (const [field, option] of [["Situação", "Concluída"], ["Prioridade", "Urgente"]] as const) {
    fireEvent.keyDown(screen.getByRole("combobox", { name: field }), { key: "Enter" });
    await userEvent.click(await screen.findByRole("option", { name: option }));
  }
  fireEvent.change(screen.getByLabelText("Horário"), { target: { value: "16:30" } });
  await submit();
  expect(save).toHaveBeenCalledWith({
    status: "done",
    priority: "urgent",
    due_date: new Date(2026, 10, 16, 16, 30).toISOString(),
  });
});

it("skips the request when the task has no edits", async () => {
  const save = editTask(null);
  await submit();
  expect(save).not.toHaveBeenCalled();
});

it("sends no type when creating without choosing one", async () => {
  const semTipo = await saveFromPanel(null);
  expect(semTipo).not.toHaveProperty("task_type");
});

it("sends the chosen type when creating", async () => {
  const save = vi.fn().mockResolvedValue(undefined);
  render(<FormularioDeTarefa aberto aoSalvar={save} aoMudarAbertura={vi.fn()} />);
  await userEvent.click(screen.getByLabelText("Tipo"));
  await userEvent.click(screen.getByRole("option", { name: "Ligação telefônica" }));
  fireEvent.change(screen.getByLabelText("O que precisa ser feito"), { target: { value: "Return call" } });
  await submit();
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ task_type: "call" }));
});

it("changes and clears the type of an existing task, only when touched", async () => {
  const save = editTask(null, { task_type: "call" });
  await userEvent.click(screen.getByLabelText("Tipo"));
  await userEvent.click(screen.getByRole("option", { name: "Visita" }));
  await submit();
  expect(save).toHaveBeenCalledWith({ task_type: "visit" });
});

it("clears the type with 'Sem tipo'", async () => {
  const save = editTask(null, { task_type: "call" });
  await userEvent.click(screen.getByLabelText("Tipo"));
  await userEvent.click(screen.getByRole("option", { name: "Sem tipo" }));
  await submit();
  expect(save).toHaveBeenCalledWith({ task_type: null });
});
