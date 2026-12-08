import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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

// Formato real do `crm-summary`: `valor_pelas_vendas` é coluna do próprio lead
// (LEAD_COLS), e a rota não devolve `crm_pipelines`.
const negocioAberto = {
  id: "lead-1",
  title: "Pedido Cartões",
  status: "open",
  value_cents: 10_000,
  currency: "BRL",
  valor_pelas_vendas: false,
};

function responderCom(negocio: Record<string, unknown>) {
  mocks.get.mockImplementation(async (url: string) => {
    if (url.startsWith("/api/v1/products")) {
      return { data: [produtoAtivo, produtoInativo] };
    }
    if (url.includes("/crm-summary")) {
      return { data: { leads: [negocio] } };
    }
    return { data: null };
  });
}

async function abrirComContatoESelecionar(onSendProduct = vi.fn()) {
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
  // Espera o crm-summary RESOLVER (não só ser chamado): os casos negativos abaixo
  // afirmam ausência, e ausência antes da resposta passaria por qualquer código.
  await waitFor(() => expect(mocks.get).toHaveBeenCalledWith("/api/v1/contacts/contact-1/crm-summary"));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  fireEvent.click(screen.getByText("Cartão de Visita"));
  return onSendProduct;
}

describe("ProductPickerDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    responderCom(negocioAberto);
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

    // Desmarcada por padrão: mandar o preço não fecha a venda.
    fireEvent.click(screen.getByRole("checkbox"));
    expect(screen.getByRole("button", { name: "Somar ao atual" }).getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "Enviar no chat" }));

    expect(onSendProduct).toHaveBeenCalledWith({
      mensagem: expect.stringContaining("Quantidade: 2"),
      atualizarNegocio: {
        leadId: "lead-1",
        valueCents: 27_980,
      },
    });
  });

  it("a caixa de atualizar o negócio nasce desmarcada", async () => {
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

    expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Enviar no chat" }));

    expect(onSendProduct).toHaveBeenCalledWith({
      mensagem: expect.stringContaining("*Cartão de Visita*"),
    });
  });

  it("fechado pelo pai (onSuccess do envio), reabre zerado: sem produto e sem a caixa marcada", async () => {
    const props = {
      onOpenChange: vi.fn(),
      contactId: "contact-1",
      onInsertText: vi.fn(),
      onSendProduct: vi.fn(),
    };
    const { rerender } = render(<ProductPickerDialog open {...props} />);
    await waitFor(() => expect(screen.getByText("Cartão de Visita")).toBeTruthy());
    fireEvent.click(screen.getByText("Cartão de Visita"));
    await waitFor(() => expect(screen.getByRole("checkbox")).toBeTruthy());
    fireEvent.click(screen.getByRole("checkbox"));
    expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(true);

    // O Composer fecha com setProductPickerOpen(false): só a prop muda, o onOpenChange não roda.
    rerender(<ProductPickerDialog open={false} {...props} />);
    rerender(<ProductPickerDialog open {...props} />);
    await waitFor(() => expect(screen.getByText("Cartão de Visita")).toBeTruthy());

    expect(screen.getByRole("button", { name: /Cartão de Visita/ }).getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect((screen.getByRole("button", { name: "Enviar no chat" }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByText("Cartão de Visita"));
    await waitFor(() => expect(screen.getByRole("checkbox")).toBeTruthy());
    expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(false);
  });

  it("não oferece atualizar negócio com venda registrada (valor_pelas_vendas)", async () => {
    responderCom({ ...negocioAberto, valor_pelas_vendas: true });
    const onSendProduct = await abrirComContatoESelecionar();

    expect(screen.getByRole("button", { name: /Cartão de Visita/ }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByRole("checkbox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Enviar no chat" }));
    expect(onSendProduct.mock.calls[0]?.[0]).not.toHaveProperty("atualizarNegocio");
  });

  it("não oferece somar quando a moeda do negócio difere da do produto", async () => {
    responderCom({ ...negocioAberto, currency: "USD" });
    await abrirComContatoESelecionar();

    expect(screen.queryByRole("checkbox")).toBeNull();
  });
});
