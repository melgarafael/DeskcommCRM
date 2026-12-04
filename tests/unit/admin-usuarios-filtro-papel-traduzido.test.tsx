/**
 * ADMIN › USUÁRIOS: O FILTRO DE PAPEL SEGUE O IDIOMA (#5641).
 *
 * O placeholder do filtro de papel estava escrito direto no JSX, em inglês,
 * enquanto as opções da lista e a coluna da tabela já passavam por `t()`.
 * O caso monta a tela em espanhol e em português e confere o placeholder
 * do filtro pelo papel de coluna.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

import { UsersClient } from "@/app/admin/(protected)/users/_client";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

vi.mock("@/hooks/useAdminUsers", () => ({
  useAdminUsers: () => ({
    data: {
      pages: [
        {
          data: [
            {
              id: "u1",
              email: "pessoa@example.com",
              full_name: "Pessoa Exemplo",
              phone: null,
              last_sign_in_at: null,
              created_at: "2026-01-01T00:00:00.000Z",
              email_confirmed_at: "2026-01-01T00:00:00.000Z",
              factors: [],
            },
          ],
        },
      ],
      isLoading: false,
      isError: false,
      hasNextPage: false,
      fetchNextPage: vi.fn(),
    }),
  }),
}));

vi.mock("@/hooks/useAdminTenants", () => ({
  useAdminTenants: () => ({
    data: {
      pages: [
        {
          data: [
            {
              id: "org1",
              slug: "organizacao-exemplo",
              display_name: "Organização Exemplo",
            },
          ],
        },
      ],
    }),
  }),
}));

function noIdioma(locale: "pt-BR" | "es") {
  return render(
    <IdiomaProvider locale={locale}>
      <UsersClient />
    </IdiomaProvider>
  );
}

afterEach(cleanup);

describe("Admin › usuários › filtro de papel traduzido", () => {
  it("em espanhol, o filtro mostra «Rol»", () => {
    noIdioma("es");
    expect(screen.getByPlaceholderText("Rol")).toBeInTheDocument();
    expect(screen.queryByPlaceholderText("Role")).toBeNull();
  });

  it("em português, o filtro mostra «Papel»", () => {
    noIdioma("pt-BR");
    expect(screen.getByPlaceholderText("Papel")).toBeInTheDocument();
    expect(screen.queryByPlaceholderText("Role")).toBeNull();
  });
});
