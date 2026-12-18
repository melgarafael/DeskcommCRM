import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AuditDetailClient } from "@/app/admin/(protected)/audit/[entryId]/_client";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

const LONG_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 15_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.0 Mobile/15E148 Safari/604.1";

vi.mock("@/hooks/useAdminAuditEntry", () => ({
  useAdminAuditEntry: () => ({
    data: {
      data: {
        entry: {
          id: "11111111-1111-4111-8111-111111111111",
          organization_id: null,
          action: "lead.updated",
          actor_user_id: null,
          resource_type: "conversation",
          resource_id: "44444444-4444-4444-8444-444444444444",
          metadata: {},
          request_id: "22222222-2222-4222-8222-222222222222",
          created_at: "2026-11-18T00:00:00.000Z",
          acting_as_platform_admin: false,
          bypassed_rls: true,
          actor_ip: "203.0.113.7",
          actor_user_agent: LONG_UA,
        },
        tenant: null,
        actor: null,
      },
    },
    isLoading: false,
    isError: false,
  }),
}));

function renderDetail(locale: "pt-BR" | "es" | "en") {
  render(
    <IdiomaProvider locale={locale}>
      <AuditDetailClient entryId="11111111-1111-4111-8111-111111111111" />
    </IdiomaProvider>,
  );
}

afterEach(cleanup);

describe("detalhe da auditoria", () => {
  it("em português, Metadados e ID da requisição aparecem traduzidos", () => {
    renderDetail("pt-BR");
    expect(screen.getByRole("heading", { name: "Metadados" })).toBeInTheDocument();
    expect(screen.getByText("ID da requisição")).toBeInTheDocument();
    expect(screen.queryByText("Metadata")).toBeNull();
    expect(screen.queryByText("Request ID")).toBeNull();
  });

  it("em espanhol, Metadatos e ID de la solicitud aparecem traduzidos", () => {
    renderDetail("es");
    expect(screen.getByRole("heading", { name: "Metadatos" })).toBeInTheDocument();
    expect(screen.getByText("ID de la solicitud")).toBeInTheDocument();
    expect(screen.queryByText("Metadata")).toBeNull();
    expect(screen.queryByText("Request ID")).toBeNull();
  });

  it("em inglês, ID da requisição aparece traduzido", () => {
    renderDetail("en");
    expect(screen.getByText("Request ID")).toBeInTheDocument();
    expect(screen.queryByText("ID da requisição")).toBeNull();
  });

  it("em português e espanhol, o bloco Actor aparece traduzido", () => {
    renderDetail("pt-BR");
    expect(screen.getByRole("heading", { name: "Quem fez" })).toBeInTheDocument();
    expect(screen.queryByText("Actor")).toBeNull();

    cleanup();

    renderDetail("es");
    expect(screen.getByRole("heading", { name: "Quién lo hizo" })).toBeInTheDocument();
    expect(screen.queryByText("Actor")).toBeNull();
  });
});

/**
 * #5941 e #5942 — o quadro de dados extras do detalhe da auditoria.
 *
 * Os rótulos nasciam literais em inglês (`label="Resource Type"` e três irmãos),
 * então apareciam em inglês nas DUAS telas. A asserção positiva sozinha não
 * prova o conserto: o valor ao lado pode continuar em inglês. Por isso cada
 * caso cobra o texto traduzido E a ausência do texto antigo.
 */
const ROTULOS_EM_INGLES = [
  "Resource Type",
  "Resource ID",
  "Bypassed RLS",
  "Actor IP",
  "User Agent",
  "User ID",
  "Email",
] as const;

describe("detalhe da auditoria: o quadro de dados extras fala o idioma da tela", () => {
  it("em português, os cinco rótulos do quadro saem traduzidos e nenhum em inglês", () => {
    renderDetail("pt-BR");
    expect(screen.getByText("Tipo de recurso")).toBeInTheDocument();
    expect(screen.getByText("ID do recurso")).toBeInTheDocument();
    expect(screen.getByText("Ignorou o RLS")).toBeInTheDocument();
    expect(screen.getByText("IP de quem fez")).toBeInTheDocument();
    expect(screen.getByText("Navegador")).toBeInTheDocument();
    for (const ingles of ROTULOS_EM_INGLES) {
      expect(screen.queryByText(ingles), `"${ingles}" ainda aparece em pt-BR`).toBeNull();
    }
  });

  it("em espanhol, os mesmos cinco saem em espanhol e nenhum em inglês", () => {
    renderDetail("es");
    expect(screen.getByText("Tipo de recurso")).toBeInTheDocument();
    expect(screen.getByText("ID del recurso")).toBeInTheDocument();
    expect(screen.getByText("Ignoró el RLS")).toBeInTheDocument();
    expect(screen.getByText("IP de quien lo hizo")).toBeInTheDocument();
    expect(screen.getByText("Navegador")).toBeInTheDocument();
    for (const ingles of ROTULOS_EM_INGLES) {
      expect(screen.queryByText(ingles), `"${ingles}" ainda aparece em es`).toBeNull();
    }
  });

  it("o valor de cada linha continua o mesmo — só o rótulo mudou", () => {
    renderDetail("pt-BR");
    // `resource_type` e `resource_id` também alimentam o deep-link "Abrir recurso",
    // por isso a contagem pode ser maior que um — o que se cobra é que apareçam.
    expect(screen.getAllByText("conversation").length).toBeGreaterThan(0);
    expect(
      screen.getAllByText("44444444-4444-4444-8444-444444444444").length,
    ).toBeGreaterThan(0);
    expect(screen.getByText("203.0.113.7")).toBeInTheDocument();
    expect(screen.getByText(LONG_UA)).toBeInTheDocument();
    const ua = screen.getByText(LONG_UA);
    expect(ua.className).not.toMatch(/\btruncate\b/);
    expect(ua.className).not.toMatch(/whitespace-nowrap/);
    expect(ua.className).toMatch(/break-all/);
    // `bypassed_rls: true` continua virando o "Sim" traduzido, nunca "true".
    expect(screen.getByText("Sim")).toBeInTheDocument();
  });
});
