import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ImportsListClient } from "./_client";

vi.mock("@/hooks/auth/AuthProvider", () => ({
  useUser: () => ({ id: "user-1" }),
  useActiveOrg: () => ({ role: "agent" }),
}));

afterEach(() => vi.unstubAllGlobals());

describe("lista de importações", () => {
  it("pede a página e ordenação da lista ao servidor", async () => {
    const fetcher = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input), "http://localhost");
      const page = Number(url.searchParams.get("page"));
      return {
        ok: true,
        json: async () => ({
          data: [
            {
              id: String(page),
              filename: `arquivo-${page}.csv`,
              status: "completed",
              total_rows: 2,
              successful_rows: 2,
              failed_rows: 0,
              conflict_rows: 0,
              created_at: "2026-12-08T00:00:00Z",
            },
          ],
          meta: { total: 25 },
        }),
      };
    });
    vi.stubGlobal("fetch", fetcher);
    const user = userEvent.setup();
    render(<ImportsListClient />);
    expect(await screen.findByRole("link", { name: "arquivo-1.csv" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Próxima página" }));
    expect(await screen.findByRole("link", { name: "arquivo-2.csv" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Arquivo/ }));
    expect(await screen.findByRole("link", { name: "arquivo-1.csv" })).toBeInTheDocument();
    expect(fetcher).toHaveBeenLastCalledWith(expect.stringContaining("order_by=filename"));
  });
});
