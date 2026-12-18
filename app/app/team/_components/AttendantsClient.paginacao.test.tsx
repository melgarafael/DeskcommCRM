import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AttendantsClient } from "./AttendantsClient";

const atendentes = Array.from({ length: 25 }, (_, i) => ({
  user_id: `u-${i}`, name: `Pessoa ${String(24 - i).padStart(2, "0")}`, email: null,
  role: "agent", is_available: false, capacity: 3, current_load: 0, schedule: {},
  updated_at: null, last_heartbeat_at: null, present: false, sector_ids: [],
}));
vi.mock("@/hooks/team/useAttendants", () => ({
  useAttendants: () => ({ data: { data: atendentes }, isLoading: false, isError: false }),
  useUpdateAvailability: () => ({ mutate: vi.fn() }),
  useRoutingConfig: () => ({ data: { data: { mode: "manual", max_retries: 3, backoff_seconds: 30 } }, isLoading: false, isError: false }),
  useUpdateRouting: () => ({ mutate: vi.fn() }),
}));
vi.mock("@/hooks/team/useSectors", () => ({
  useSectors: () => ({ data: { data: [] } }), useAssignSector: () => ({ mutate: vi.fn() }),
}));

describe("tabela de atendentes", () => {
  it("ordena o conjunto antes de paginar", async () => {
    const user = userEvent.setup();
    render(<AttendantsClient canManage={false} setoresLigado={false} />);
    expect(screen.getByText("Pessoa 24")).toBeInTheDocument();
    expect(screen.queryByText("Pessoa 00")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Atendente/ }));
    expect(screen.getByText("Pessoa 00")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Próxima página" }));
    expect(screen.getByText("Pessoa 24")).toBeInTheDocument();
  });
});
