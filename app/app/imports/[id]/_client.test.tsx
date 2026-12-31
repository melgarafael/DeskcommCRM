import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ImportDetailClient } from "./_client";

vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({ user: { id: "u1" }, activeOrg: { id: "o1", role: "agent" } }),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("navega as linhas e preserva o filtro de conflitos", async () => {
  const fetchMock = vi.fn(async (url: string) => {
    const qs = new URL(url, "http://localhost").searchParams;
    const page = Number(qs.get("page"));
    return {
      ok: true,
      json: async () => ({
        data: {
          batch: { filename: "lista.csv", status: "done" },
          rows: [{ id: String(page), row_number: page, status: "ok" }],
        },
        meta: { total: 45 },
      }),
    };
  });
  vi.stubGlobal("fetch", fetchMock);
  render(<ImportDetailClient id="batch-a" />);
  expect(await screen.findByText("lista.csv")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Próxima página" }));
  await waitFor(() =>
    expect(fetchMock.mock.calls.some(([url]) => url.includes("page=2"))).toBe(true),
  );
  fireEvent.click(screen.getByRole("checkbox"));
  await waitFor(() =>
    expect(
      fetchMock.mock.calls.some(
        ([url]) => url.includes("page=1") && url.includes("status=conflict"),
      ),
    ).toBe(true),
  );
});
