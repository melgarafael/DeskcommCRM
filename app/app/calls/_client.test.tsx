import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CallsClient } from "./_client";

const mocks = vi.hoisted(() => ({ page: vi.fn() }));
vi.mock("@/hooks/calls/useCallsQuery", () => ({
  useCallsPage: (...args: unknown[]) => mocks.page(...args),
  useDialCall: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/contacts/useTelefoneExemplo", () => ({ useTelefoneExemplo: () => "00000000" }));
afterEach(cleanup);
it("permite navegar e inverter a ordem das chamadas", () => {
  mocks.page.mockReturnValue({ data: { data: [], meta: { total: 45 } }, isLoading: false, isError: false });
  render(<CallsClient />);
  fireEvent.click(screen.getByRole("button", { name: "Próxima página" }));
  expect(mocks.page).toHaveBeenLastCalledWith(2, 20, "desc");
  fireEvent.click(screen.getByRole("button", { name: /Data/ }));
  expect(mocks.page).toHaveBeenLastCalledWith(1, 20, "asc");
});
