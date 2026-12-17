/**
 * A FATURAÇÃO NA TELA DO NEGÓCIO (#6420, fatia 1) — o rótulo do documento
 * segue o PERFIL DO PAÍS da organização.
 *
 * A prova da régua está em `tests/unit/negocio-fatura-para-a-empresa.test.ts`;
 * aqui é a tela: marcar «Uma empresa» mostra firma, documento e morada, e o
 * documento aparece como «NIF/NIPC» em Portugal — nunca «CNPJ» — e «CNPJ» no
 * Brasil (o vocabulário de hoje). A morada fiscal só aparece quando a pessoa
 * DESMARCA «igual à de entrega».
 */
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ValoresDeFaturacaoNoFormulario } from "@/lib/leads/faturacao";

let paisDaOrganizacao: string | null = "PT";

vi.mock("@/hooks/auth/AuthProvider", () => ({
  useActiveOrg: () => ({ country: paisDaOrganizacao }),
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));

import { CamposDeFaturacao } from "@/components/kanban/CamposDeFaturacao";

function Formulario() {
  const [valores, setValores] = useState<ValoresDeFaturacaoNoFormulario>({
    billing_to: "contact",
    billing_company_name: "",
    billing_tax_id: "",
    billing_address: "",
    billing_address_same_as_delivery: true,
  });
  return <CamposDeFaturacao valores={valores} onChange={setValores} />;
}

beforeEach(() => {
  paisDaOrganizacao = "PT";
});

afterEach(() => {
  cleanup();
});

describe("CamposDeFaturacao — «Faturar a» no negócio", () => {
  it("começa em «o próprio contato» e não pede dados de empresa", () => {
    render(<Formulario />);
    expect(screen.getByLabelText("O próprio contato")).toBeChecked();
    expect(screen.queryByLabelText("Firma")).toBeNull();
  });

  it("PT: «Uma empresa» mostra firma, NIF/NIPC e morada — nunca CNPJ", async () => {
    const user = userEvent.setup();
    render(<Formulario />);
    await user.click(screen.getByLabelText("Uma empresa"));

    expect(screen.getByLabelText("Firma")).toBeTruthy();
    expect(screen.getByLabelText("NIF/NIPC")).toBeTruthy();
    expect(screen.queryByLabelText("CNPJ")).toBeNull();
    expect(screen.getByLabelText("Morada de faturação igual à de entrega")).toBeChecked();
    expect(screen.queryByLabelText("Morada fiscal")).toBeNull();
  });

  it("PT: desmarcar «igual à de entrega» abre a morada fiscal separada", async () => {
    const user = userEvent.setup();
    render(<Formulario />);
    await user.click(screen.getByLabelText("Uma empresa"));
    await user.click(screen.getByLabelText("Morada de faturação igual à de entrega"));

    expect(screen.getByLabelText("Morada fiscal")).toBeTruthy();
  });

  it("BR: o rótulo do documento segue o perfil do país (CNPJ)", async () => {
    paisDaOrganizacao = "BR";
    const user = userEvent.setup();
    render(<Formulario />);
    await user.click(screen.getByLabelText("Uma empresa"));

    expect(screen.getByLabelText("CNPJ")).toBeTruthy();
    expect(screen.queryByLabelText("NIF/NIPC")).toBeNull();
  });
});
