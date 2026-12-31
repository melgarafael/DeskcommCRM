/**
 * PAINEL DA PLATAFORMA › ADMINISTRADORES: A COLUNA "ESCOPO" SEGUE O IDIOMA (#5535).
 *
 * O cabeçalho estava escrito direto no JSX, em inglês ("Scope"), enquanto as
 * colunas vizinhas já passavam por `t()`. O caso monta o esqueleto de
 * carregamento da tabela, que não precisa de dados, em espanhol e em
 * português, e confere o cabeçalho pelo papel de coluna.
 */
import { createElement } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import "@testing-library/jest-dom/vitest";

import { PlatformAdminsTableSkeleton } from "@/components/admin/platform-admins/PlatformAdminsTable";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

function noIdioma(locale: "pt-BR" | "es") {
  return render(createElement(IdiomaProvider, { locale, children: <PlatformAdminsTableSkeleton /> }));
}

afterEach(cleanup);

describe("Administradores da plataforma › coluna Escopo", () => {
  it("em espanhol, a coluna aparece como Alcance", () => {
    noIdioma("es");
    expect(screen.getByRole("columnheader", { name: "Alcance" })).toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "Scope" })).toBeNull();
  });

  it("em português, a coluna aparece como Escopo", () => {
    noIdioma("pt-BR");
    expect(screen.getByRole("columnheader", { name: "Escopo" })).toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "Scope" })).toBeNull();
  });
});
