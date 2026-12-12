import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AuditFiltersAdmin } from "@/components/admin/audit/AuditFiltersAdmin";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

function montar(locale: "pt-BR" | "es" | "en") {
  render(
    <IdiomaProvider locale={locale}>
      <AuditFiltersAdmin filters={{}} onChange={vi.fn()} tenants={[]} />
    </IdiomaProvider>,
  );
}

afterEach(cleanup);

describe("filtros da auditoria no painel da plataforma", () => {
  it("mostra Ações e ID de quem fez em português", () => {
    montar("pt-BR");

    expect(screen.getByRole("button", { name: "Ações" })).toBeTruthy();
    expect(screen.getByPlaceholderText("ID de quem fez")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Tenants" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Actions" })).toBeNull();
    expect(screen.queryByPlaceholderText("Actor (user ID)")).toBeNull();
  });

  it("mostra Acciones e ID de quien lo hizo em espanhol", () => {
    montar("es");

    expect(screen.getByRole("button", { name: "Acciones" })).toBeTruthy();
    expect(screen.getByPlaceholderText("ID de quien lo hizo")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Tenants" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Actions" })).toBeNull();
    expect(screen.queryByPlaceholderText("Actor (user ID)")).toBeNull();
  });

  it("mantém Actions e Actor (user ID) em inglês", () => {
    montar("en");

    expect(screen.getByRole("button", { name: "Actions" })).toBeTruthy();
    expect(screen.getByPlaceholderText("Actor (user ID)")).toBeTruthy();
    expect(screen.queryByPlaceholderText("ID de quem fez")).toBeNull();
  });
});
