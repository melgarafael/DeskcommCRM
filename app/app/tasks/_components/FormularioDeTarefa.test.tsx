import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, expect, it, vi } from "vitest";

import type { NovaTarefa, RegraDeRecorrencia, Tarefa } from "@/lib/tarefas/tipos";

import { FormularioDeTarefa } from "./FormularioDeTarefa";

vi.mock("@/hooks/auth/AuthProvider", () => ({ useUser: () => ({ id: "operator" }) }));
vi.mock("@/hooks/inbox/useAssignableMembers", () => ({
  useAssignableMembers: () => ({ isSuccess: true, data: [] }),
}));

beforeAll(() => {
  HTMLElement.prototype.scrollIntoView ??= () => {};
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

function editTask(rule: RegraDeRecorrencia | null) {
  const save = vi.fn<(task: NovaTarefa) => Promise<void>>().mockResolvedValue(undefined);
  render(<FormularioDeTarefa aberto tarefa={existingTask(rule)} aoSalvar={save} aoMudarAbertura={vi.fn()} />);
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
  const save = vi.fn<(task: NovaTarefa) => Promise<void>>().mockResolvedValue(undefined);
  render(
    <FormularioDeTarefa
      aberto
      tarefa={task}
      leadId="deal"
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
