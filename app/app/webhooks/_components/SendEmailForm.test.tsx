/**
 * #7601: na ação «Enviar e-mail», cada nome leva ao campo do próprio envio.
 *
 * Com dois envios na mesma regra, um id fixo faria o nome do segundo levar ao
 * campo do primeiro. Por isso o teste monta dois formulários na mesma tela e
 * exige um campo por envio, com ids diferentes.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ActionConfigForm } from "./ActionConfigForm";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/lib/api/client", () => ({
  apiClient: { get: vi.fn(async () => ({ data: [] })) },
}));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({ activeOrg: { modulos_ligados: [] } }),
}));

type Destinatario = "fixo" | "membro_da_equipe";

function config(destinatario: Destinatario) {
  return {
    destinatario,
    email_fixo: "vendas@empresa.com",
    membro_id: "",
    assunto: "Sua proposta",
    corpo: "Oi {{nome}}",
    formato: "texto",
  };
}

/** Dois envios de e-mail na mesma tela, como numa regra com duas ações. */
function montarDois(destinatario: Destinatario) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ActionConfigForm action={{ type: "send_email", config: config(destinatario) }} onChange={vi.fn()} />
      <ActionConfigForm action={{ type: "send_email", config: config(destinatario) }} onChange={vi.fn()} />
    </QueryClientProvider>,
  );
}

function umCampoPorEnvio(nome: string) {
  const campos = screen.getAllByLabelText(nome);
  expect(campos).toHaveLength(2);
  const [primeiro, segundo] = campos;
  expect(primeiro?.id).toBeTruthy();
  expect(primeiro?.id).not.toBe(segundo?.id);
}

describe("ação «Enviar e-mail»: cada nome leva ao campo do próprio envio (#7601)", () => {
  it("com destinatário fixo, os cinco nomes da tela levam cada um ao seu campo", () => {
    montarDois("fixo");
    for (const nome of ["Destinatário", "Assunto", "Endereço de e-mail", "Corpo do e-mail", "Formato do corpo"]) {
      umCampoPorEnvio(nome);
    }
    // O nome leva ao campo certo, e não a outro do mesmo envio.
    expect(screen.getAllByLabelText("Endereço de e-mail")[0]).toHaveValue("vendas@empresa.com");
    expect(screen.getAllByLabelText("Assunto")[0]).toHaveValue("Sua proposta");
    expect(screen.getAllByLabelText("Corpo do e-mail")[0]).toHaveValue("Oi {{nome}}");
  });

  it("com uma pessoa da equipe, o seletor da pessoa também tem o seu nome", () => {
    montarDois("membro_da_equipe");
    umCampoPorEnvio("Pessoa da equipe");
    umCampoPorEnvio("Destinatário");
  });
});
