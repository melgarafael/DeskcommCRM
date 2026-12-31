/**
 * PAINEL DA PLATAFORMA › AUDITORIA: AS COLUNAS "AÇÃO" E "QUEM FEZ" SEGUEM O IDIOMA (#5476).
 *
 * Os dois cabeçalhos estavam escritos direto no JSX, em inglês ("Action" e
 * "Actor"), enquanto as colunas vizinhas já passavam por `t()`. O caso monta o
 * esqueleto de carregamento da tabela, que não precisa de dados, em espanhol
 * e em português, e confere os dois cabeçalhos pelo papel de coluna.
 */
import { createElement } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import "@testing-library/jest-dom/vitest";

import { AuditTableSkeleton } from "@/components/admin/audit/AuditTable";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

function noIdioma(locale: "pt-BR" | "es") {
  return render(createElement(IdiomaProvider, { locale, children: <AuditTableSkeleton /> }));
}

afterEach(cleanup);

describe("Auditoria da plataforma › colunas Ação e Quem fez", () => {
  it("em espanhol, as duas colunas aparecem traduzidas", () => {
    noIdioma("es");
    expect(screen.getByRole("columnheader", { name: "Acción" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Quién lo hizo" })).toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "Action" })).toBeNull();
    expect(screen.queryByRole("columnheader", { name: "Actor" })).toBeNull();
  });

  it("em português, as duas colunas aparecem em português", () => {
    noIdioma("pt-BR");
    expect(screen.getByRole("columnheader", { name: "Ação" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Quem fez" })).toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "Action" })).toBeNull();
    expect(screen.queryByRole("columnheader", { name: "Actor" })).toBeNull();
  });
});
