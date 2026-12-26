/**
 * PESSOAS: OS RÓTULOS DE "NOVA PESSOA" LEVAM AO CAMPO (#7089).
 *
 * "Nome completo" e "E-mail" eram rótulos soltos: clicar neles não punha o
 * cursor no campo, e leitor de tela não anunciava o nome. O caso abre o diálogo
 * e procura cada campo pelo rótulo, que só o encontra se os dois estão ligados.
 */
import { createElement } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

import { PeopleListClient } from "@/app/app/people/_client";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: true, json: async () => ({ data: [] }) })),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Pessoas › diálogo Nova pessoa", () => {
  it("os rótulos Nome completo e E-mail estão ligados aos seus campos", async () => {
    render(createElement(IdiomaProvider, { locale: "pt-BR", children: <PeopleListClient /> }));
    fireEvent.click(screen.getByRole("button", { name: "Nova pessoa" }));

    expect(await screen.findByLabelText("Nome completo")).toBeInTheDocument();
    expect(screen.getByLabelText("E-mail")).toBeInTheDocument();
  });
});
