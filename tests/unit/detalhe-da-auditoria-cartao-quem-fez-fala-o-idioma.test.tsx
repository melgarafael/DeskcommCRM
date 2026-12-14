import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AuditDetailClient } from "@/app/admin/(protected)/audit/[entryId]/_client";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

/**
 * #5943 — o cartão «Quem fez» do detalhe da auditoria.
 *
 * O teste irmão (`detalhe-da-auditoria-fala-o-idioma.test.tsx`) monta o registro
 * SEM autor (`actor: null`), e nesse caminho a tela cai em «Sem actor
 * registrado»: `User ID` e `Email` nem chegam ao DOM. Este arquivo existe para o
 * outro caminho — `actor` preenchido (`{ id, email }`) —, que é onde os dois
 * rótulos em inglês apareciam.
 *
 * O e-mail é dado pessoal e a tela o mostra MASCARADO (`maskEmail`): a asserção
 * do valor prova que só o rótulo mudou, e travaria quem trocasse o rótulo
 * "consertando" a máscara de passagem.
 */
vi.mock("@/hooks/useAdminAuditEntry", () => ({
  useAdminAuditEntry: () => ({
    data: {
      data: {
        entry: {
          id: "11111111-1111-4111-8111-111111111111",
          organization_id: null,
          action: "lead.updated",
          actor_user_id: "33333333-3333-4333-8333-333333333333",
          resource_type: "conversation",
          resource_id: "44444444-4444-4444-8444-444444444444",
          metadata: {},
          request_id: "22222222-2222-4222-8222-222222222222",
          created_at: "2026-11-18T00:00:00.000Z",
          acting_as_platform_admin: false,
          bypassed_rls: true,
          actor_ip: "203.0.113.7",
          actor_user_agent: "Mozilla/5.0",
        },
        tenant: null,
        actor: { id: "33333333-3333-4333-8333-333333333333", email: "maria@empresa.com" },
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

/** Os sete rótulos em inglês dos três quadros desta tela (#5941, #5942, #5943). */
const ROTULOS_EM_INGLES = [
  "Resource Type",
  "Resource ID",
  "Bypassed RLS",
  "Actor IP",
  "User Agent",
  "User ID",
  "Email",
] as const;

afterEach(cleanup);

describe("detalhe da auditoria com autor: o cartão «Quem fez» fala o idioma da tela", () => {
  it("em português, ID do usuário e E-mail aparecem traduzidos e nenhum dos sete em inglês", () => {
    renderDetail("pt-BR");
    expect(screen.getByRole("heading", { name: "Quem fez" })).toBeInTheDocument();
    expect(screen.getByText("ID do usuário")).toBeInTheDocument();
    expect(screen.getByText("E-mail")).toBeInTheDocument();
    for (const ingles of ROTULOS_EM_INGLES) {
      expect(screen.queryByText(ingles), `"${ingles}" ainda aparece em pt-BR`).toBeNull();
    }
  });

  it("em espanhol, ID del usuario e Correo aparecem traduzidos e nenhum dos sete em inglês", () => {
    renderDetail("es");
    expect(screen.getByRole("heading", { name: "Quién lo hizo" })).toBeInTheDocument();
    expect(screen.getByText("ID del usuario")).toBeInTheDocument();
    expect(screen.getByText("Correo")).toBeInTheDocument();
    for (const ingles of ROTULOS_EM_INGLES) {
      expect(screen.queryByText(ingles), `"${ingles}" ainda aparece em es`).toBeNull();
    }
  });

  it("em inglês, as quatro chaves novas saem do catálogo en e nenhuma cai no português", () => {
    // O `en` é idioma visível; chave ausente do en.json volta em português.
    renderDetail("en");
    for (const rotulo of ["Resource ID", "Bypassed RLS", "Actor IP", "User ID"]) {
      expect(screen.getByText(rotulo), `"${rotulo}" sumiu da tela em inglês`).toBeInTheDocument();
    }
    for (const pt of ["ID do recurso", "Ignorou o RLS", "IP de quem fez", "ID do usuário"]) {
      expect(screen.queryByText(pt), `"${pt}" aparece em português na tela em inglês`).toBeNull();
    }
  });

  it("o e-mail continua mascarado e o ID do autor continua inteiro", () => {
    renderDetail("pt-BR");
    // `maskEmail("maria@empresa.com")` = primeira letra + até 4 asteriscos + domínio.
    expect(screen.getByText("m****@empresa.com")).toBeInTheDocument();
    expect(screen.queryByText("maria@empresa.com")).toBeNull();
    expect(screen.getByText("33333333-3333-4333-8333-333333333333")).toBeInTheDocument();
  });
});
