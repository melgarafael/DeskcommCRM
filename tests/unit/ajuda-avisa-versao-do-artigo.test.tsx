// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

import type { ActiveOrg, AuthUser } from "@/lib/auth/types";
import { AjudaConteudo } from "@/app/app/ajuda/_client";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

/**
 * O ARTIGO DE AJUDA DIZ A PARTIR DE QUE VERSÃO VALE (#3567, F4; doc 517).
 *
 * Todo item visível da Ajuda carrega "Vale a partir da versão X". A tela NÃO
 * compara com a versão da instalação: o artigo vem na mesma imagem que o exibe,
 * então dentro do app a instalação nunca está atrás do próprio texto, e o único
 * aviso possível seria o falso, logo depois de uma atualização (doc 517). O
 * aviso de atraso é da F3 (/guias).
 *
 * Só o contexto de entrada é sintético (`useAuth`), no mesmo recorte de
 * `ajuda-conteudo.test.tsx`. Componente, dicionário, catálogos e hub são os reais.
 */

const authRef: {
  user: Pick<AuthUser, "is_platform_admin" | "support" | "idioma">;
  activeOrg: ActiveOrg | null;
} = { user: { is_platform_admin: false, idioma: "pt-BR" }, activeOrg: null };

vi.mock("@/hooks/auth/AuthProvider", () => ({ useAuth: () => authRef }));

beforeEach(() => {
  authRef.user = { is_platform_admin: false, idioma: "pt-BR" };
  authRef.activeOrg = {
    orgId: "org-a",
    name: "Organização sintética",
    role: "manager",
    interface_settings: {
      preset: "completa",
      destinos: ["/app/inbox", "/app/kanban", "/app/contacts"],
    },
  };
});
afterEach(cleanup);

/** Os links de artigo do hub (o testid é `ajuda-` + href com `/` trocado por `-`). */
function artigos() {
  return screen.getAllByRole("link").filter((link) =>
    /^ajuda--app-/.test(link.getAttribute("data-testid") ?? ""),
  );
}

describe("o artigo de ajuda diz a partir de que versão vale (#3567, F4)", () => {
  it.each([
    ["pt-BR", "Vale a partir da versão 1.97.0"],
    ["en", "Valid from version 1.97.0"],
    ["es", "Válido a partir de la versión 1.97.0"],
  ])("⭐ todo artigo visível mostra o rótulo, em %s", (locale, rotulo) => {
    render(
      <IdiomaProvider locale={locale}>
        <AjudaConteudo />
      </IdiomaProvider>,
    );

    const lista = artigos();
    expect(lista.length).toBeGreaterThan(0);
    for (const link of lista) expect(link).toHaveTextContent(rotulo);
  });

  it("a tela não afirma nada sobre a versão da instalação", () => {
    render(<AjudaConteudo />);

    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByText(/esta instalação está na/i)).toBeNull();
  });
});
