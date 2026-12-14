/**
 * ADMIN › USUÁRIOS: O PLACEHOLDER DO FILTRO DE PAPEL PASSA POR `t()` (#5641).
 *
 * O placeholder estava escrito direto no JSX, em inglês ("Role"), enquanto as
 * opções da lista e a coluna da tabela já passavam por `t()`.
 *
 * Hoje o filtro sempre tem valor ("all" quando nada foi escolhido), então o
 * Radix mostra «Todos os roles» e nunca o placeholder — medido no PR #5654.
 * O placeholder só reaparece se esse padrão mudar. Por isso o caso troca o
 * `SelectValue` por um que imprime o placeholder: é ele que se confere aqui.
 */
import type { ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

import { UsersClient } from "@/app/admin/(protected)/users/_client";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

vi.mock("@/components/ui/select", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/ui/select")>()),
  SelectValue: ({ placeholder }: { placeholder?: ReactNode }) => (
    <span data-testid="placeholder">{placeholder}</span>
  ),
}));

vi.mock("@/hooks/useAdminUsers", () => ({
  useAdminUsers: () => ({
    data: { pages: [{ data: [] }] },
    isLoading: false,
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
  }),
}));

vi.mock("@/hooks/useAdminTenants", () => ({
  useAdminTenants: () => ({ data: { pages: [{ data: [] }] } }),
}));

function placeholdersNoIdioma(locale: "pt-BR" | "es") {
  render(
    <IdiomaProvider locale={locale}>
      <UsersClient />
    </IdiomaProvider>,
  );
  return screen.getAllByTestId("placeholder").map((el) => el.textContent);
}

afterEach(cleanup);

describe("Admin › usuários › placeholder do filtro de papel", () => {
  it("em espanhol, é «Rol»; o de tenant segue «Tenant»", () => {
    expect(placeholdersNoIdioma("es")).toEqual(["Tenant", "Rol"]);
  });

  it("em português, é «Papel»", () => {
    expect(placeholdersNoIdioma("pt-BR")).toEqual(["Tenant", "Papel"]);
  });
});
