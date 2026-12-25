/**
 * Só a organização da Ucrânia muda a tela Empresas. Portugal e os demais países
 * continuam com os rótulos e a consulta de CNPJ, que é o que o servidor confere.
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const pais = vi.hoisted(() => ({ atual: null as string | null }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/hooks/auth/AuthProvider", () => ({ usePaisDaOrgAtiva: () => pais.atual }));

import { CompaniesListClient } from "./_client";

async function abrirNovaEmpresa() {
  render(<CompaniesListClient />);
  await userEvent.setup().click(screen.getByRole("button", { name: /Nova empresa/ }));
  return screen.getByRole("dialog");
}

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: true, json: async () => ({ data: [], meta: { total: 0 } }) })),
  );
});

describe("tela Empresas por país", () => {
  it.each([null, "BR", "PT", "ZZ"])("país %s: a tela de sempre", async (codigo) => {
    pais.atual = codigo;
    const dialogo = await abrirNovaEmpresa();
    for (const rotulo of ["Razão social", "CNPJ", "UF", "CEP", "Consultar CNPJ"])
      expect(dialogo).toHaveTextContent(rotulo);
    expect(dialogo).not.toHaveTextContent("Tipo de empresa");
    expect(screen.getByPlaceholderText("00.000.000/0000-00")).toBeInTheDocument();
  });

  it("Ucrânia: tipo de empresa e Код ЄДРПОУ, sem consulta de CNPJ; Razão social fica", async () => {
    pais.atual = "UA";
    const dialogo = await abrirNovaEmpresa();
    for (const rotulo of ["Razão social", "Tipo de empresa", "Код ЄДРПОУ", "Código postal"])
      expect(dialogo).toHaveTextContent(rotulo);
    expect(dialogo).not.toHaveTextContent("CNPJ");
    expect(screen.queryByPlaceholderText("00.000.000/0000-00")).toBeNull();
    // ЄДРПОУ tem 8 dígitos; o РНОКПП do FOP, 10.
    expect(screen.getByPlaceholderText("00000000")).toBeInTheDocument();
    await userEvent.setup().selectOptions(screen.getByLabelText("Tipo de empresa"), "sole_proprietor");
    expect(screen.getByPlaceholderText("0000000000")).toBeInTheDocument();
  });
});
