/**
 * ADMIN › USUÁRIOS: O NOME DO FILTRO DE PAPEL PASSA POR `t()` (#5641).
 *
 * O filtro sempre tem valor ("Todos os papéis" quando nada foi escolhido), então
 * quem diz o que ele filtra é o nome acessível do `FiltroDeLista`.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

import { UsersClient } from "@/app/admin/(protected)/users/_client";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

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
  useAdminTenantsTodos: () => ({ data: [], isLoading: false }),
}));

function nomesNoIdioma(locale: "pt-BR" | "es") {
  render(
    <IdiomaProvider locale={locale}>
      <UsersClient />
    </IdiomaProvider>,
  );
  return screen.getAllByRole("combobox").map((el) => el.getAttribute("aria-label"));
}

afterEach(cleanup);

describe("Admin › usuários › nome do filtro de papel", () => {
  it("em espanhol", () => {
    expect(nomesNoIdioma("es")).toEqual(["Filtrar por tenant", "Filtrar por rol"]);
  });

  it("em português", () => {
    expect(nomesNoIdioma("pt-BR")).toEqual(["Filtrar por tenant", "Filtrar por papel"]);
  });
});
