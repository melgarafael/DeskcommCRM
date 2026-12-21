/**
 * LGPD NO ADMIN: PEDIDO ENCERRADO NÃO MOSTRA PRAZO EM ATRASO (#6750).
 *
 * O `risk_level` da rota (`computeRiskLevel`) e a linha do tempo do detalhe
 * olham só o `due_at`: um pedido concluído, falho ou recusado com prazo no
 * passado aparecia na lista com o selo "Vencido" e, no detalhe, com
 * "Nd em atraso" e a barra vermelha. Encerrado não tem prazo correndo.
 */
import type { ReactElement } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LgpdRequestAdminDetail } from "@/app/admin/(protected)/lgpd/requests/[id]/_client";
import { LgpdRequestsTable } from "@/components/admin/lgpd/LgpdRequestsTable";
import type { AdminLgpdRequest, AdminLgpdStatus } from "@/hooks/useAdminLGPDRequests";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";
import { STATUS_ENCERRADOS } from "@/lib/lgpd/types";

const estado = vi.hoisted(() => ({ status: "received" as string }));

function pedido(overrides: Partial<AdminLgpdRequest> = {}): AdminLgpdRequest {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    organization_id: "22222222-2222-4222-8222-222222222222",
    request_type: "redact",
    status: "received",
    // Prazo vencido há anos: qualquer pedido ABERTO está em atraso.
    received_at: "2020-01-01T12:00:00.000Z",
    due_at: "2020-01-16T00:00:00.000Z",
    completed_at: null,
    contact_id: null,
    external_customer_id: null,
    attempts: 0,
    emergency: false,
    scope: "contact",
    error_message: null,
    // Sem organização: a célula vira "—" e a tabela não precisa do TooltipProvider.
    tenant_name: null,
    tenant_slug: null,
    risk_level: "expired",
    ...overrides,
  };
}

vi.mock("@/hooks/useAdminLgpdRequest", () => ({
  useAdminLgpdRequest: () => ({
    data: {
      data: {
        request: {
          ...pedido({ status: estado.status as AdminLgpdStatus }),
          source: null,
          result: null,
          request_payload: {},
          created_at: "2020-01-01T12:00:00.000Z",
          updated_at: "2020-01-01T12:00:00.000Z",
        },
        tenant: null,
        audit_trail: [],
      },
    },
    isLoading: false,
    error: null,
  }),
}));

function comIdioma(ui: ReactElement) {
  return render(<IdiomaProvider locale="pt-BR">{ui}</IdiomaProvider>);
}

afterEach(cleanup);

describe("lista do admin: selo de risco", () => {
  it.each(STATUS_ENCERRADOS)("pedido %s com prazo vencido não mostra 'Vencido'", (status) => {
    comIdioma(<LgpdRequestsTable data={[pedido({ status })]} />);
    expect(screen.queryByText("Vencido")).toBeNull();
  });

  it("controle: pedido aberto com prazo vencido continua 'Vencido'", () => {
    comIdioma(<LgpdRequestsTable data={[pedido({ status: "received" })]} />);
    expect(screen.getByText("Vencido")).toBeInTheDocument();
  });
});

describe("detalhe do admin: linha do tempo SLA", () => {
  it.each(STATUS_ENCERRADOS)("pedido %s não diz 'em atraso' nem pinta a barra de vermelho", (status) => {
    estado.status = status;
    comIdioma(<LgpdRequestAdminDetail id="11111111-1111-4111-8111-111111111111" />);
    expect(screen.queryByText(/em atraso/)).toBeNull();
    expect(screen.getByRole("progressbar")).not.toHaveClass("bg-red-500");
  });

  it("controle: pedido aberto com prazo vencido diz 'em atraso' e a barra é vermelha", () => {
    estado.status = "received";
    comIdioma(<LgpdRequestAdminDetail id="11111111-1111-4111-8111-111111111111" />);
    expect(screen.getByText(/\d+d em atraso/)).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toHaveClass("bg-red-500");
  });
});
