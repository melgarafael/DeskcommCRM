import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProductPickerDialog } from "./ProductPickerDialog";

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
}));

vi.mock("@/lib/api/client", () => ({
  apiClient: { get: mocks.get },
}));

vi.mock("@/hooks/i18n/useT", () => ({
  useT: () => (texto: string) => texto,
}));

vi.mock("@/hooks/i18n/useLocaleDeData", () => ({
  useTagDeIdioma: () => "pt-BR",
}));

const produtoAtivo = {
  id: "prod-1",
  codigo: "CV-1000",
  nome: "Cartão de Visita",
  descricao: "Couchê 300g",
  marca: "Expressiva",
  categoria: "Impressos",
  capacidade: null,
  preco_cents: 8990,
  moeda: "BRL",
  custo_cents: null,
  controla_estoque: true,
  quantidade: 12,
  ativo: true,
  origem: "manual",
  imagem_url: null,
  fotos: [],
  updated_at: "2026-12-07T10:00:00Z",
};

const produtoInativo = {
  ...produtoAtivo,
  id: "prod-2",
  codigo: "OLD-1",
  nome: "Produto Desativado",
  ativo: false,
};

describe("ProductPickerDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.get.mockImplementation(async (url: string) => {
      if (url.startsWith("/api/v1/products")) {
        return { data: [produtoAtivo, produtoInativo] };
      }
      if (url.includes("/crm-summary")) {
        return {
          data: {
            leads: [
              {
                id: "lead-1",
                title: "Pedido Cartões",
                status: "open",
                value_cents: 10_000,
                currency: "BRL",
                crm_pipelines: { settings: { valor_pelas_vendas: false } },
              },
            ],
          },
        };
      }
      return { data: null };
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("lista apenas produtos ativos com preço e permite inserir no campo", async () => {
    const onInsertText = vi.fn();
    const onOpenChange = vi.fn();

    render(
      <ProductPickerDialog
        open
        onOpenChange={onOpenChange}
        onInsertText={onInsertText}
        onSendProduct={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("Cartão de Visita")).toBeTruthy();
    });
    expect(screen.queryByText("Produto Desativado")).toBeNull();

    fireEvent.click(screen.getByText("Cartão de Visita"));
    fireEvent.click(screen.getByRole("button", { name: "Inserir no campo" }));

    expect(onInsertText).toHaveBeenCalledTimes(1);
    expect(onInsertText.mock.calls[0]?.[0]).toContain("*Cartão de Visita* (CV-1000)");
    expect(onInsertText.mock.calls[0]?.[0]).toContain("89,90");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("envia no chat e calcula a soma no valor do negócio aberto", async () => {
    const onSendProduct = vi.fn();

    render(
      <ProductPickerDialog
        open
        onOpenChange={vi.fn()}
        contactId="contact-1"
        onInsertText={vi.fn()}
        onSendProduct={onSendProduct}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("Cartão de Visita")).toBeTruthy();
    });

    fireEvent.click(screen.getByText("Cartão de Visita"));
    fireEvent.click(screen.getByRole("button", { name: "Aumentar quantidade" }));

    await waitFor(() => {
      expect(screen.getByText(/Atualizar valor do negócio/)).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "Enviar no chat" }));

    expect(onSendProduct).toHaveBeenCalledWith({
      mensagem: expect.stringContaining("Quantidade: 2"),
      atualizarNegocio: {
        leadId: "lead-1",
        valueCents: 27_980,
      },
    });
  });

  it("permite enviar sem atualizar o negócio quando a opção é desmarcada", async () => {
    const onSendProduct = vi.fn();

    render(
      <ProductPickerDialog
        open
        onOpenChange={vi.fn()}
        contactId="contact-1"
        onInsertText={vi.fn()}
        onSendProduct={onSendProduct}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("Cartão de Visita")).toBeTruthy();
    });

    fireEvent.click(screen.getByText("Cartão de Visita"));
    await waitFor(() => {
      expect(screen.getByRole("checkbox")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Enviar no chat" }));

    expect(onSendProduct).toHaveBeenCalledWith({
      mensagem: expect.stringContaining("*Cartão de Visita*"),
    });
  });
});
