import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { UsersTableAdmin } from "./UsersTableAdmin";
import type { AdminUserRow } from "@/hooks/useAdminUsers";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/i18n/useLocaleDeData", () => ({ useLocaleDeData: () => undefined }));

describe("tabela de usuários da plataforma", () => {
  it("encaminha ordenação e navegação ao servidor", () => {
    const data: AdminUserRow[] = [
      {
        user_id: "u",
        organization_id: "o",
        role: "agent",
        accepted_at: null,
        revoked_at: null,
        tenant_name: "Empresa",
        tenant_slug: "empresa",
        email: "u@example.test",
        full_name: "Usuário",
        last_sign_in_at: null,
        created_at: "2026-01-01T00:00:00Z",
      },
    ];
    const ordenar = vi.fn();
    const pagina = vi.fn();
    render(
      <UsersTableAdmin
        data={data}
        pagina={1}
        tamanho={20}
        total={21}
        totalDePaginas={2}
        carregando={false}
        direcao="asc"
        onOrdenar={ordenar}
        onPagina={pagina}
        onTamanho={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /E-mail/ }));
    expect(ordenar).toHaveBeenCalledWith("email");
    fireEvent.click(screen.getByRole("button", { name: "Próxima página" }));
    expect(pagina).toHaveBeenCalledWith(2);
  });
});
