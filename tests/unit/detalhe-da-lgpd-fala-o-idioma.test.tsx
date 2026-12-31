import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LgpdRequestAdminDetail } from "@/app/admin/(protected)/lgpd/requests/[id]/_client";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

vi.mock("@/hooks/useAdminLgpdRequest", () => ({
  useAdminLgpdRequest: () => ({
    data: {
      data: {
        request: {
          id: "11111111-1111-4111-8111-111111111111",
          organization_id: "22222222-2222-4222-8222-222222222222",
          request_type: "data_request",
          status: "received",
          received_at: "2026-11-18T00:00:00.000Z",
          due_at: null,
          completed_at: null,
          contact_id: "33333333-3333-4333-8333-333333333333",
          external_customer_id: "cliente-externo-de-teste",
          attempts: 0,
          emergency: false,
          scope: "contact",
          error_message: null,
          tenant_name: null,
          tenant_slug: null,
          risk_level: "ok",
          source: null,
          result: null,
          request_payload: {},
          created_at: "2026-11-18T00:00:00.000Z",
          updated_at: "2026-11-18T00:00:00.000Z",
        },
        tenant: null,
        audit_trail: [],
      },
    },
    isLoading: false,
    error: null,
  }),
}));

function renderDetail(locale: "pt-BR" | "es") {
  render(
    <IdiomaProvider locale={locale}>
      <LgpdRequestAdminDetail id="11111111-1111-4111-8111-111111111111" />
    </IdiomaProvider>,
  );
}

afterEach(cleanup);

describe("detalhe da requisição LGPD", () => {
  it("em português, os IDs do contato e do cliente externo aparecem traduzidos", () => {
    renderDetail("pt-BR");
    expect(screen.getByText("ID do contato")).toBeInTheDocument();
    expect(screen.getByText("ID do cliente externo")).toBeInTheDocument();
    expect(screen.queryByText("Contact ID")).toBeNull();
    expect(screen.queryByText("External customer ID")).toBeNull();
  });

  it("em espanhol, os IDs do contato e do cliente externo aparecem traduzidos", () => {
    renderDetail("es");
    expect(screen.getByText("ID del contacto")).toBeInTheDocument();
    expect(screen.getByText("ID del cliente externo")).toBeInTheDocument();
    expect(screen.queryByText("Contact ID")).toBeNull();
    expect(screen.queryByText("External customer ID")).toBeNull();
  });

  it("exibe os IDs completos sem truncar em telas estreitas", () => {
    renderDetail("pt-BR");
    const requestIdEl = screen.getByText("11111111-1111-4111-8111-111111111111");
    const contactIdEl = screen.getByText("33333333-3333-4333-8333-333333333333");

    expect(requestIdEl).not.toHaveClass("truncate");
    expect(requestIdEl).toHaveClass("break-all", "min-w-0");
    expect(contactIdEl).not.toHaveClass("truncate");
    expect(contactIdEl).toHaveClass("break-all", "min-w-0");
  });

  it("valor de texto comum quebra entre palavras, nunca no meio de uma", () => {
    renderDetail("pt-BR");
    const externo = screen.getByText("cliente-externo-de-teste");

    expect(externo).toHaveClass("break-words", "min-w-0");
    expect(externo).not.toHaveClass("break-all");
    expect(externo).not.toHaveClass("truncate");
  });
});
