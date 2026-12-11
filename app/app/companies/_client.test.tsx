import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CompaniesListClient } from "./_client";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/components/crm-b2b/FormPessoaComContato", () => ({ FormPessoaComContato: () => null }));

afterEach(() => vi.unstubAllGlobals());

describe("lista de empresas", () => {
  it("navega e ordena na API com o total completo", async () => {
    const fetcher = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input), "http://localhost");
      const page = Number(url.searchParams.get("page"));
      return {
        ok: true,
        json: async () => ({
          data: [
            {
              id: String(page),
              trade_name: `Empresa ${page}`,
              legal_name: `Empresa ${page}`,
              updated_at: "2026-12-08T00:00:00Z",
              enrichment_status: "ok",
            },
          ],
          meta: { total: 25 },
        }),
      };
    });
    vi.stubGlobal("fetch", fetcher);
    const user = userEvent.setup();
    render(<CompaniesListClient />);
    expect(await screen.findByRole("link", { name: "Empresa 1" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Próxima página" }));
    expect(await screen.findByRole("link", { name: "Empresa 2" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Razão social/ }));
    expect(await screen.findByRole("link", { name: "Empresa 1" })).toBeInTheDocument();
    expect(fetcher).toHaveBeenLastCalledWith(expect.stringContaining("order_by=legal_name"));
  });
});
