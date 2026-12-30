/**
 * A FATURAÇÃO NA TELA DO NEGÓCIO (#6420, fatia 1) — o rótulo do documento
 * segue o PERFIL DO PAÍS da organização, e o vocabulário segue o IDIOMA.
 *
 * A prova da régua está em `tests/unit/negocio-fatura-para-a-empresa.test.ts`;
 * aqui é a tela: em pt-BR as chaves são as do Brasil («Razão social», «Endereço
 * fiscal», «Endereço de cobrança igual ao de entrega») e o documento é o
 * rótulo do perfil do país («CNPJ» no Brasil, «NIPC» em Portugal); em pt-PT as
 * formas de Portugal vêm do catálogo (`pt-PT.json`: «Firma», «Morada fiscal»,
 * «Morada de faturação igual à de entrega», «NIF/NIPC»). O endereço fiscal só
 * aparece quando a pessoa DESMARCA «igual à de entrega».
 */
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ValoresDeFaturacaoNoFormulario } from "@/lib/leads/faturacao";

let paisDaOrganizacao: string | null = "PT";
let idiomaDaTela: "pt-BR" | "pt-PT" = "pt-BR";

vi.mock("@/hooks/auth/AuthProvider", () => ({
  useActiveOrg: () => ({ country: paisDaOrganizacao }),
}));
vi.mock("@/hooks/i18n/useT", async () => {
  const { traduzir } = await import("@/lib/i18n/dicionario");
  return { useT: () => (s: string) => traduzir(s, idiomaDaTela) };
});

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
  idiomaDaTela = "pt-BR";
});

afterEach(() => {
  cleanup();
});

describe("CamposDeFaturacao — «Faturar a» no negócio", () => {
  it("começa em «o próprio contato» e não pede dados de empresa", () => {
    render(<Formulario />);
    expect(screen.getByLabelText("O próprio contato")).toBeChecked();
    expect(screen.queryByLabelText("Razão social")).toBeNull();
  });

  it("pt-BR (PT): chaves pt-BR, documento pelo rótulo do perfil (NIPC) — nunca CNPJ, nunca NIF/NIPC fixo", async () => {
    const user = userEvent.setup();
    render(<Formulario />);
    await user.click(screen.getByLabelText("Uma empresa"));

    expect(screen.getByLabelText("Razão social")).toBeTruthy();
    expect(screen.getByLabelText("NIPC")).toBeTruthy();
    expect(screen.queryByLabelText("NIF/NIPC")).toBeNull();
    expect(screen.queryByLabelText("CNPJ")).toBeNull();
    expect(screen.queryByLabelText("Firma")).toBeNull();
    expect(screen.getByLabelText("Endereço de cobrança igual ao de entrega")).toBeChecked();
    expect(screen.queryByLabelText("Endereço fiscal")).toBeNull();
  });

  it("pt-PT: as formas de Portugal vêm do catálogo (Firma, NIF/NIPC, Morada)", async () => {
    idiomaDaTela = "pt-PT";
    const user = userEvent.setup();
    render(<Formulario />);
    await user.click(screen.getByLabelText("Uma empresa"));

    expect(screen.getByLabelText("Firma")).toBeTruthy();
    expect(screen.getByLabelText("NIF/NIPC")).toBeTruthy();
    expect(screen.queryByLabelText("Razão social")).toBeNull();
    expect(screen.getByLabelText("Morada de faturação igual à de entrega")).toBeChecked();
    expect(screen.queryByLabelText("Morada fiscal")).toBeNull();
  });

  it("pt-PT: desmarcar «igual à de entrega» abre a morada fiscal separada", async () => {
    idiomaDaTela = "pt-PT";
    const user = userEvent.setup();
    render(<Formulario />);
    await user.click(screen.getByLabelText("Uma empresa"));
    await user.click(screen.getByLabelText("Morada de faturação igual à de entrega"));

    expect(screen.getByLabelText("Morada fiscal")).toBeTruthy();
  });

  it("BR (pt-BR): o rótulo do documento segue o perfil do país (CNPJ)", async () => {
    paisDaOrganizacao = "BR";
    const user = userEvent.setup();
    render(<Formulario />);
    await user.click(screen.getByLabelText("Uma empresa"));

    expect(screen.getByLabelText("CNPJ")).toBeTruthy();
    expect(screen.getByLabelText("Razão social")).toBeTruthy();
    expect(screen.queryByLabelText("NIF/NIPC")).toBeNull();
  });
});
