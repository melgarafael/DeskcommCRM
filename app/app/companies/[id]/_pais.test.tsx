/**
 * Editar empresa na Ucrânia. A importação não grava o tipo: a edição abre sem
 * tipo escolhido e não manda nenhum, senão quem importou um РНОКПП receberia
 * "ЄДРПОУ inválido" ao salvar qualquer campo.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({
    user: { id: "u-1", is_platform_admin: false },
    activeOrg: { orgId: "o-1", name: "ТОВ", role: "manager", country: "UA" },
  }),
}));

import { CompanyDetailClient } from "./_client";

let legal_nature: string | null = null;
const pedidos: Array<Record<string, unknown>> = [];

beforeEach(() => {
  pedidos.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "PATCH") pedidos.push(JSON.parse(init.body as string));
      const company = { id: "e-1", legal_name: "ФОП Тест", cnpj: "1759013776", legal_nature };
      return { ok: true, json: async () => ({ data: { company, people: [], contacts: [] } }) };
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

async function abrirEdicao() {
  render(<CompanyDetailClient id="e-1" />);
  fireEvent.click(await screen.findByRole("button", { name: "Editar empresa" }));
  return (await screen.findByLabelText("Tipo de empresa")) as HTMLSelectElement;
}

async function salvar() {
  fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
  await waitFor(() => expect(pedidos).toHaveLength(1));
  return pedidos[0];
}

it("sem tipo gravado: abre sem escolha e salva sem mandar o tipo", async () => {
  legal_nature = null;
  expect((await abrirEdicao()).value).toBe("");
  expect(await salvar()).not.toHaveProperty("legal_nature");
});

it("sem tipo gravado: o tipo escolhido na edição vai no pedido", async () => {
  legal_nature = null;
  fireEvent.change(await abrirEdicao(), { target: { value: "sole_proprietor" } });
  expect(await salvar()).toHaveProperty("legal_nature", "sole_proprietor");
});

it("com tipo gravado: a edição abre nele", async () => {
  legal_nature = "individual";
  expect((await abrirEdicao()).value).toBe("individual");
});
