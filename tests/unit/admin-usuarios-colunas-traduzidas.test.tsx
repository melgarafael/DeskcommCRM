/**
 * PAINEL DA PLATAFORMA › USUÁRIOS: AS COLUNAS "E-MAIL" E "PAPEL" SEGUEM O IDIOMA (#5477).
 *
 * Os dois cabeçalhos estavam escritos direto no JSX, em inglês ("Email" e
 * "Role"), enquanto as colunas vizinhas já passavam por `t()`. O caso monta o
 * esqueleto de carregamento da tabela, que não precisa de dados, em espanhol
 * e em português, e confere os dois cabeçalhos pelo papel de coluna.
 */
import { createElement } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import "@testing-library/jest-dom/vitest";

import { UsersTableAdminSkeleton } from "@/components/admin/users/UsersTableAdmin";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

function noIdioma(locale: "pt-BR" | "es") {
  return render(createElement(IdiomaProvider, { locale, children: <UsersTableAdminSkeleton /> }));
}

afterEach(cleanup);

describe("Usuários da plataforma › colunas E-mail e Papel", () => {
  it("em espanhol, as duas colunas aparecem traduzidas", () => {
    noIdioma("es");
    expect(screen.getByRole("columnheader", { name: "Correo" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Rol" })).toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "Email" })).toBeNull();
    expect(screen.queryByRole("columnheader", { name: "Role" })).toBeNull();
  });

  it("em português, as duas colunas aparecem em português", () => {
    noIdioma("pt-BR");
    expect(screen.getByRole("columnheader", { name: "E-mail" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Papel" })).toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "Email" })).toBeNull();
    expect(screen.queryByRole("columnheader", { name: "Role" })).toBeNull();
  });
});
