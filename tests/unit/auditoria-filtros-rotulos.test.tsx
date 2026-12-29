/**
 * AUDITORIA: O NOME DE CADA FILTRO ESTÁ LIGADO AO SEU CAMPO (#7090).
 *
 * Os quatro `label` ficavam soltos em cima dos campos: clicar no nome não
 * levava o cursor ao filtro, e o leitor de tela não o anunciava. O caso procura
 * cada campo pelo nome, clica no nome e confere que o foco foi para o campo.
 * O hook de dados devolve lista vazia: o que se mede é só a barra de filtros.
 */
import { createElement } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

import { AuditClient } from "@/app/app/audit/_client";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

vi.mock("@/hooks/audit/useAuditQuery", () => ({
  useAuditQuery: () => ({
    data: { pages: [{ data: [] }] },
    isLoading: false,
    isError: false,
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
  }),
}));

beforeEach(() => {
  render(createElement(IdiomaProvider, { locale: "pt-BR", children: <AuditClient /> }));
});

afterEach(cleanup);

describe("Auditoria › nomes dos filtros", () => {
  it.each([
    ["Ação contém", { placeholder: "ex: lead.created" }],
    ["Tipo de recurso", { placeholder: "ex: contact" }],
    ["De", { type: "datetime-local" }],
    ["Até", { type: "datetime-local" }],
  ])("clicar em «%s» leva ao campo certo", async (nome, atributos) => {
    const campo = screen.getByLabelText(nome);
    for (const [atributo, valor] of Object.entries(atributos)) {
      expect(campo).toHaveAttribute(atributo, valor);
    }

    await userEvent.click(screen.getByText(nome));
    expect(campo).toHaveFocus();
  });

  it("«De» e «Até» levam a campos diferentes", () => {
    expect(screen.getByLabelText("De")).not.toBe(screen.getByLabelText("Até"));
  });
});
