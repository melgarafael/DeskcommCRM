/**
 * ADMIN › DETALHE DO USUÁRIO: A COLUNA "PAPEL" SEGUE O IDIOMA (#5536).
 *
 * O cabeçalho estava escrito direto no JSX, em inglês, enquanto as colunas
 * vizinhas já passavam por `t()`. O caso monta a tela em espanhol e em
 * português com um vínculo e confere o cabeçalho pelo papel de coluna.
 */
import { createElement } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

import { UserDetailClient } from "@/app/admin/(protected)/users/[id]/_client";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

vi.mock("@/hooks/useAdminUser", () => ({
  useAdminUser: () => ({
    data: {
      data: {
        user: {
          id: "u1",
          email: "pessoa@example.com",
          full_name: "Pessoa Exemplo",
          phone: null,
          last_sign_in_at: null,
          senha_pendente: true,
          created_at: "2026-01-01T00:00:00.000Z",
          email_confirmed_at: "2026-01-01T00:00:00.000Z",
          factors: [],
        },
        memberships: [
          {
            organization_id: "org1",
            tenant_name: "Organização Exemplo",
            tenant_slug: "organizacao-exemplo",
            role: "admin",
            accepted_at: "2026-01-01T00:00:00.000Z",
            revoked_at: null,
          },
        ],
        recent_audit: [],
      },
    },
    isLoading: false,
    isError: false,
  }),
}));

// Os botões de reenviar o acesso usam uma mutação; aqui só importa a tela em volta.
vi.mock("@/hooks/useTenantMembers", () => ({ useReenviarAcesso: () => ({ isPending: false, mutate: vi.fn() }) }));

function noIdioma(locale: "pt-BR" | "es") {
  return render(createElement(IdiomaProvider, { locale, children: <UserDetailClient id="u1" /> }));
}

afterEach(cleanup);

describe("Admin › detalhe do usuário › cabeçalhos dos vínculos", () => {
  it("em espanhol, a coluna aparece como Rol", () => {
    noIdioma("es");
    expect(screen.getByRole("columnheader", { name: "Rol" })).toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "Role" })).toBeNull();
    expect(screen.getByRole("button", { name: "Copiar enlace de acceso" })).toBeInTheDocument();
  });

  it("em português, a coluna aparece como Papel", () => {
    noIdioma("pt-BR");
    expect(screen.getByRole("columnheader", { name: "Papel" })).toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "Role" })).toBeNull();
  });
});
