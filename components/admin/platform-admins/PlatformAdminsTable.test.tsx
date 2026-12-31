import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PlatformAdminsTable } from "./PlatformAdminsTable";
import type { PlatformAdminEntry } from "@/hooks/useAdminPlatformAdmins";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/i18n/useLocaleDeData", () => ({ useLocaleDeData: () => undefined }));

describe("tabela de administradores da plataforma", () => {
  it("ordena todos os administradores antes de dividir em páginas", () => {
    const rows: PlatformAdminEntry[] = Array.from({ length: 25 }, (_, i) => ({
      id: `id-${i}`,
      user_id: `id-${i}`,
      user_email: `pessoa-${String(24 - i).padStart(2, "0")}@example.test`,
      user_name: null,
      granted_by: null,
      granted_by_email: null,
      granted_at: "2026-01-01T00:00:00Z",
      scope: null,
      mfa_required: false,
      reason: null,
      revoked_at: null,
      revoked_by: null,
      revoked_by_email: null,
      revoke_reason: null,
    }));
    render(<PlatformAdminsTable data={rows} />);
    expect(screen.getByText("pessoa-24@example.test")).toBeInTheDocument();
    expect(screen.queryByText("pessoa-00@example.test")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Usuário/ }));
    expect(screen.getByText("pessoa-00@example.test")).toBeInTheDocument();
    expect(
      within(screen.getByRole("navigation", { name: "Paginação" })).getByTestId("paginacao-resumo"),
    ).toHaveTextContent("Mostrando 1–20 de 25");
    fireEvent.click(screen.getByRole("button", { name: "Próxima página" }));
    expect(screen.getByText("pessoa-24@example.test")).toBeInTheDocument();
    expect(screen.queryByText("pessoa-00@example.test")).not.toBeInTheDocument();
  });
});
