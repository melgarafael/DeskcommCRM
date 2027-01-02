import { afterEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, within } from "@testing-library/react";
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

describe("CNPJ lookup in the new company dialog", () => {
  const originalCnpj = "11222333000181";
  const correctedCnpj = "12345678000195";
  const errorMessage = "Não foi possível consultar o CNPJ.";

  async function openForm(lookup: (input: string, init?: RequestInit) => Promise<Response>) {
    vi.stubGlobal("fetch", vi.fn((input: string, init?: RequestInit) =>
      input.startsWith("/api/v1/companies/lookup?")
        ? lookup(input, init)
        : Promise.resolve(Response.json({ data: [], meta: { total: 0 } })),
    ));
    const user = userEvent.setup();
    render(<CompaniesListClient />);
    await user.click(screen.getByRole("button", { name: "Nova empresa" }));
    const cnpj = screen.getByPlaceholderText("00.000.000/0000-00");
    await user.type(cnpj, originalCnpj);
    return { user, cnpj };
  }

  function companyResponse(cnpj: string, name: string) {
    return Response.json({ data: { cnpj, fields: { legal_name: name }, already_registered: false } });
  }

  it("discards an earlier lookup after the operator changes CNPJ", async () => {
    const original = Promise.withResolvers<Response>();
    const corrected = Promise.withResolvers<Response>();
    const lookup = vi.fn()
      .mockReturnValueOnce(original.promise)
      .mockReturnValueOnce(corrected.promise);
    const { user, cnpj } = await openForm(lookup);
    await user.click(screen.getByRole("button", { name: "Consultar CNPJ" }));
    expect(screen.getByRole("button", { name: "Criar" })).toBeDisabled();
    await user.clear(cnpj);
    await user.type(cnpj, correctedCnpj);
    await user.click(screen.getByRole("button", { name: "Consultar CNPJ" }));

    expect(lookup).toHaveBeenCalledTimes(2);
    expect(lookup.mock.calls[0]?.[1].signal.aborted).toBe(true);
    await act(async () => original.resolve(companyResponse(originalCnpj, "Earlier company")));
    expect(cnpj).toHaveValue(correctedCnpj);
    expect(screen.queryByDisplayValue("Earlier company")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Consultando…" })).toBeDisabled();

    await act(async () => corrected.resolve(companyResponse(correctedCnpj, "Correct company")));
    expect(await screen.findByDisplayValue("Correct company")).toBeInTheDocument();
  });

  it("ignores a lookup that finishes after the dialog is closed", async () => {
    const pending = Promise.withResolvers<Response>();
    const lookup = vi.fn().mockReturnValue(pending.promise);
    const { user } = await openForm(lookup);
    await user.click(screen.getByRole("button", { name: "Consultar CNPJ" }));
    await user.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(lookup.mock.calls[0]?.[1].signal.aborted).toBe(true);
    await act(async () => pending.resolve(companyResponse(originalCnpj, "Earlier company")));

    await user.click(screen.getByRole("button", { name: "Nova empresa" }));
    expect(screen.getByRole("button", { name: "Consultar CNPJ" })).toBeEnabled();
    expect(screen.queryByDisplayValue("Earlier company")).not.toBeInTheDocument();
  });

  it.each([
    ["an unreadable response", () => Promise.resolve(new Response("<html>gateway</html>"))],
    ["a failed network request", () => Promise.reject(new TypeError("Failed to fetch"))],
  ])("keeps the entered CNPJ and allows retry after %s", async (_scenario, fail) => {
    const lookup = vi.fn()
      .mockImplementationOnce(fail)
      .mockImplementationOnce(() => Promise.resolve(companyResponse(originalCnpj, "Known company")));
    const { user, cnpj } = await openForm(lookup);
    await user.click(screen.getByRole("button", { name: "Consultar CNPJ" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(errorMessage);
    expect(cnpj).toHaveValue(originalCnpj);
    expect(screen.queryByText("Dados públicos preenchidos. Revise antes de criar.")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Consultar CNPJ" }));
    expect(await screen.findByDisplayValue("Known company")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("rótulos do diálogo Nova empresa", () => {
  it("clicar em cada rótulo leva ao seu campo", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ data: [], meta: { total: 0 } })),
    );
    const user = userEvent.setup();
    render(<CompaniesListClient />);
    await user.click(screen.getByRole("button", { name: "Nova empresa" }));
    const dialogo = within(screen.getByRole("dialog"));

    const rotulos = [
      "Razão social",
      "Nome fantasia",
      "CNPJ",
      "E-mail",
      "Telefone",
      "Rua",
      "Número",
      "Complemento",
      "Bairro",
      "Cidade",
      "UF",
      "CEP",
    ];
    const campos = new Set<HTMLElement>();
    for (const rotulo of rotulos) {
      const campo = dialogo.getByRole("textbox", { name: rotulo });
      await user.click(dialogo.getByText(rotulo, { selector: "label" }));
      expect(campo).toHaveFocus();
      campos.add(campo);
    }
    expect(campos.size).toBe(rotulos.length);
  });
});
