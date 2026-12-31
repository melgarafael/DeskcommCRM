import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { apiClient } from "@/lib/api/client";
import { OutrosNegociosDoContato } from "./OutrosNegociosDoContato";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));
vi.mock("@/lib/api/client", () => ({ apiClient: { get: vi.fn() } }));

describe("OutrosNegociosDoContato (#6412 item 9)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("exibe somente os outros negócios do contato (exclui o atual) com funil, etapa, status e link", async () => {
    vi.mocked(apiClient.get).mockResolvedValueOnce({
      data: {
        leads: [
          {
            id: "lead-atual",
            title: "Venda atual",
            status: "open",
            value_cents: 100000,
            currency: "BRL",
            crm_pipelines: { name: "Vendas" },
            crm_stages: { name: "Proposta" },
          },
          {
            id: "lead-outro",
            title: "Instalação do ar",
            status: "won",
            value_cents: 250000,
            currency: "BRL",
            crm_pipelines: { name: "Instalações" },
            crm_stages: { name: "Concluído" },
          },
        ],
      },
    });

    render(
      <OutrosNegociosDoContato
        contactId="contato-1"
        leadAtualId="lead-atual"
        ativo
      />,
    );

    const link = await screen.findByRole("link", { name: /Instalação do ar/ });
    expect(link).toHaveAttribute("href", "/app/leads/lead-outro");
    expect(screen.getByText("Instalações · Concluído")).toBeInTheDocument();
    expect(screen.getByText("Ganho")).toBeInTheDocument();
    expect(screen.queryByText("Venda atual")).not.toBeInTheDocument();
    expect(apiClient.get).toHaveBeenCalledWith(
      "/api/v1/contacts/contato-1/crm-summary",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("não renderiza nada quando só existe o negócio atual", async () => {
    vi.mocked(apiClient.get).mockResolvedValueOnce({
      data: {
        leads: [
          {
            id: "lead-atual",
            title: "Venda atual",
            status: "open",
            value_cents: 100000,
          },
        ],
      },
    });

    const { container } = render(
      <OutrosNegociosDoContato
        contactId="contato-1"
        leadAtualId="lead-atual"
        ativo
      />,
    );

    await waitFor(() => expect(apiClient.get).toHaveBeenCalled());
    expect(container.firstChild).toBeNull();
  });

  it("não chama a API quando contactId é null ou ativo é false", () => {
    const r1 = render(
      <OutrosNegociosDoContato contactId={null} leadAtualId="lead-1" ativo />,
    );
    expect(r1.container.firstChild).toBeNull();

    const r2 = render(
      <OutrosNegociosDoContato contactId="contato-1" leadAtualId="lead-1" ativo={false} />,
    );
    expect(r2.container.firstChild).toBeNull();
    expect(apiClient.get).not.toHaveBeenCalled();
  });

  it("é fail-open: erro na API não quebra o card e não exibe erro", async () => {
    vi.mocked(apiClient.get).mockRejectedValueOnce(new Error("boom"));

    const { container } = render(
      <OutrosNegociosDoContato
        contactId="contato-1"
        leadAtualId="lead-atual"
        ativo
      />,
    );

    await waitFor(() => expect(apiClient.get).toHaveBeenCalled());
    expect(container.firstChild).toBeNull();
  });
});
