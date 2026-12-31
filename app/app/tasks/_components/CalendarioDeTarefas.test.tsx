import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import type { Tarefa } from "@/lib/tarefas/tipos";
import { CalendarioDeTarefas } from "./CalendarioDeTarefas";

it("opens an overflow task without starting a new task for that day", async () => {
  const user = userEvent.setup();
  const today = new Date();
  const date = new Date(today.getFullYear(), today.getMonth(), 15, 12);
  const tasks: Tarefa[] = Array.from({ length: 5 }, (_, i) => ({
    id: String(i),
    title: `Task ${i + 1}`,
    organization_id: "org",
    description: null,
    due_date: date.toISOString(),
    priority: "medium",
    status: "pending",
    lead_id: null,
    contact_id: null,
    demanda_id: null,
    assigned_to: null,
    created_by: null,
    recurrence: null,
    created_at: date.toISOString(),
    updated_at: date.toISOString(),
  }));
  const openTask = vi.fn();
  const createTask = vi.fn();
  render(
    <CalendarioDeTarefas
      tarefas={tasks}
      podeEditar
      aoAbrirTarefa={openTask}
      aoClicarNoDia={createTask}
    />,
  );

  expect(screen.queryByRole("button", { name: "Task 5" })).toBeNull();
  const toggle = screen.getByRole("button", { name: "+2 mais" });
  await user.click(toggle);
  expect(createTask).not.toHaveBeenCalled();
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  await user.tab();
  expect(screen.getByRole("button", { name: "Task 4" })).toHaveFocus();
  await user.click(screen.getByRole("button", { name: "Task 5" }));
  expect(openTask).toHaveBeenCalledWith(tasks[4]);
  expect(createTask).not.toHaveBeenCalled();

  await user.click(screen.getByRole("button", { name: "Recolher" }));
  expect(screen.queryByRole("button", { name: "Task 5" })).toBeNull();
  expect(createTask).not.toHaveBeenCalled();
  await user.click(screen.getByText("15"));
  expect(createTask).toHaveBeenCalledTimes(1);
});
