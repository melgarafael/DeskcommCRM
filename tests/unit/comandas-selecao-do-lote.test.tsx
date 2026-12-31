import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { AtendimentosSemComanda, type Pendente } from "@/app/app/comandas/_pendentes";

function appointment(id: number, price: number | null = 1000): Pendente {
  return {
    appointment_id: String(id),
    title: `Appointment ${id}`,
    starts_at: "2026-09-01T10:00:00Z",
    contact_id: null,
    service_name: null,
    suggested_price_cents: price,
  };
}

function mount(rows: Pendente[]) {
  const onFaturar = vi.fn();
  const panel = (pendentes: Pendente[]) => (
    <AtendimentosSemComanda
      pendentes={pendentes}
      formas={[{ id: "pix", name: "Pix", account_id: "account" }]}
      moeda="BRL"
      podeLancar
      pendenteDeEnvio={false}
      onFaturar={onFaturar}
    />
  );
  const { rerender } = render(panel(rows));
  fireEvent.change(screen.getByTestId("forma-do-lote"), { target: { value: "pix" } });
  return { onFaturar, refresh: (next: Pendente[]) => rerender(panel(next)) };
}

const checkbox = (id: number) => screen.getByTestId<HTMLInputElement>(`pendente-${id}`);
const submit = () => screen.getByTestId<HTMLButtonElement>("faturar-lote");
const fullQueue = () => Array.from({ length: 51 }, (_, i) => appointment(i + 1));

describe("Batch billing selection", () => {
  it("lets the operator bill the last row after the first 50 have left the queue", () => {
    const rows = fullQueue();
    const { onFaturar, refresh } = mount(rows);
    for (let i = 1; i <= 50; i++) fireEvent.click(checkbox(i));
    fireEvent.click(submit());
    expect(onFaturar).toHaveBeenCalledWith({
      appointment_ids: rows.slice(0, 50).map((row) => row.appointment_id),
      payment_method_id: "pix",
    });

    refresh([appointment(51)]);
    expect(submit().disabled).toBe(true);
    fireEvent.click(checkbox(51));
    fireEvent.click(submit());
    expect(onFaturar).toHaveBeenLastCalledWith({
      appointment_ids: ["51"],
      payment_method_id: "pix",
    });
  });

  it("keeps the total and submitted IDs in sync when a selected service loses its price", () => {
    const { onFaturar, refresh } = mount([appointment(1), appointment(2)]);
    fireEvent.click(checkbox(1));
    fireEvent.click(checkbox(2));
    refresh([appointment(1, null), appointment(2)]);

    expect(checkbox(1).disabled).toBe(true);
    expect(checkbox(1).checked).toBe(false);
    expect(submit().textContent).toContain("10,00");
    fireEvent.click(submit());
    expect(onFaturar).toHaveBeenCalledWith({ appointment_ids: ["2"], payment_method_id: "pix" });
  });

  it("does not preselect a returning appointment after the queue has emptied", () => {
    const { refresh } = mount([appointment(1)]);
    fireEvent.click(checkbox(1));
    refresh([]);
    refresh([appointment(1)]);
    expect(checkbox(1).checked).toBe(false);
    expect(submit().disabled).toBe(true);
  });

  it("explains the 50-item limit and lets the operator swap an appointment", () => {
    const rows = fullQueue();
    const { onFaturar } = mount(rows);
    for (let i = 1; i <= 50; i++) fireEvent.click(checkbox(i));
    expect(checkbox(51).disabled).toBe(true);
    expect(screen.getByRole("status").textContent).toContain("50");

    fireEvent.click(checkbox(1));
    expect(checkbox(51).disabled).toBe(false);
    fireEvent.click(checkbox(51));
    fireEvent.click(submit());
    expect(onFaturar).toHaveBeenCalledWith({
      appointment_ids: rows.slice(1).map((row) => row.appointment_id),
      payment_method_id: "pix",
    });
  });
});
