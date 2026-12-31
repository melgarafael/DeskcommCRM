import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PeopleListClient } from "./_client";

afterEach(() => vi.unstubAllGlobals());

describe("lista de pessoas", () => {
  it("navega e ordena na API com o total completo", async () => {
    const fetcher = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input), "http://localhost");
      const page = Number(url.searchParams.get("page"));
      return {
        ok: true,
        json: async () => ({
          data: [
            { id: String(page), full_name: `Pessoa ${page}`, updated_at: "2026-12-08T00:00:00Z" },
          ],
          meta: { total: 25 },
        }),
      };
    });
    vi.stubGlobal("fetch", fetcher);
    const user = userEvent.setup();
    render(<PeopleListClient />);
    expect(await screen.findByRole("link", { name: "Pessoa 1" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Próxima página" }));
    expect(await screen.findByRole("link", { name: "Pessoa 2" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Nome/ }));
    expect(await screen.findByRole("link", { name: "Pessoa 1" })).toBeInTheDocument();
    expect(fetcher).toHaveBeenLastCalledWith(expect.stringContaining("order_by=full_name"));
  });
});
