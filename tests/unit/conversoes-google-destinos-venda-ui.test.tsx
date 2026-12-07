import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DestinosVendaGoogle } from "@/app/app/settings/conversoes/_destinosVendaGoogle";
import type { DestinoDeVendaGoogle } from "@/lib/conversoes/destinos-venda-google";

const mocks = vi.hoisted(() => ({
  salvar: vi.fn(),
  criar: vi.fn(),
  sucesso: vi.fn(),
  erro: vi.fn(),
}));
vi.mock("@/app/actions/settings/salvarDestinosVendaGoogle", () => ({
  salvarDestinosVendaGoogle: mocks.salvar,
}));
vi.mock("@/app/actions/settings/acoesDeConversaoGoogle", () => ({
  criarAcaoDeConversaoGoogle: mocks.criar,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { success: mocks.sucesso, error: mocks.erro } }));

const destino: DestinoDeVendaGoogle = {
  id: "existente",
  googleCustomerId: "1112223333",
  googleLoginCustomerId: null,
  googleActionId: "42",
  enabled: true,
  configuredAt: "2026-11-28T12:00:00Z",
};
function abrir(destinos: DestinoDeVendaGoogle[] | null = []) {
  render(
    <DestinosVendaGoogle
      destinos={destinos}
      idioma="pt-BR"
      podeCriarAcao
      categoria="PURCHASE"
      contasSugeridas={[{ customerId: "2223334444", label: "Unidade B", loginCustomerId: null }]}
    />,
  );
}
const linha = (id = "nova-0") => within(screen.getByTestId(`destino-venda-${id}`));
function preencherNova() {
  fireEvent.click(screen.getByRole("button", { name: "Adicionar conta para vendas" }));
  const nova = linha();
  fireEvent.change(nova.getByLabelText("ID da conta de destino"), {
    target: { value: "222-333-4444" },
  });
  fireEvent.change(nova.getByLabelText("Ação de conversão da venda (ID)"), {
    target: { value: "77" },
  });
  return nova;
}
afterEach(cleanup);
beforeEach(() => {
  vi.clearAllMocks();
  mocks.salvar.mockResolvedValue({ ok: true });
  mocks.criar.mockResolvedValue({ ok: true, dados: { id: "99", nome: "Venda Unidade B" } });
});

describe("destinos de venda na tela", () => {
  it("salva a nova conta sem reenviar ou sobrescrever a configuração da conta existente", async () => {
    abrir([destino]);
    const nova = preencherNova();
    fireEvent.click(nova.getByRole("button", { name: "Salvar destino" }));
    await waitFor(() =>
      expect(mocks.salvar).toHaveBeenCalledExactlyOnceWith({
        google_customer_id: "2223334444",
        google_login_customer_id: null,
        google_action_id: "77",
        enabled: true,
      }),
    );
    await waitFor(() => expect(nova.getByLabelText("ID da conta de destino")).toBeDisabled());
    expect(linha("existente").getByLabelText("Ação de conversão da venda (ID)")).toHaveValue("42");
    expect(nova.queryByRole("button", { name: "Descartar" })).toBeNull();
  });

  it("pausar depende de salvar e preserva ação e conta", async () => {
    abrir([destino]);
    const atual = linha("existente");
    expect(atual.getByLabelText("ID da conta de destino")).toBeDisabled();
    fireEvent.click(atual.getByRole("switch", { name: "Enviar vendas para esta conta" }));
    expect(mocks.salvar).not.toHaveBeenCalled();
    fireEvent.click(atual.getByRole("button", { name: "Salvar destino" }));
    await waitFor(() =>
      expect(mocks.salvar).toHaveBeenCalledWith({
        google_customer_id: destino.googleCustomerId,
        google_login_customer_id: null,
        google_action_id: "42",
        enabled: false,
      }),
    );
  });

  it("cria a ação na conta e MCC selecionados", async () => {
    abrir();
    const nova = preencherNova();
    fireEvent.change(nova.getByLabelText("ID da conta administradora (MCC, opcional)"), {
      target: { value: "999-999-9999" },
    });
    expect(nova.getByLabelText("Ação de conversão da venda (ID)")).toHaveValue("");
    fireEvent.click(nova.getByRole("button", { name: "Criar no Google" }));
    await waitFor(() =>
      expect(mocks.criar).toHaveBeenCalledWith({
        nome: "Venda · Unidade B",
        categoria: "PURCHASE",
        incluir_em_conversoes: true,
        google_customer_id: "2223334444",
        google_login_customer_id: "9999999999",
      }),
    );
    await waitFor(() =>
      expect(nova.getByLabelText("Ação de conversão da venda (ID)")).toHaveValue("99"),
    );
  });

  it("não permite edição quando a leitura falhou", () => {
    abrir(null);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Não foi possível ler os destinos de venda",
    );
    expect(screen.queryByRole("button")).toBeNull();
    expect(mocks.salvar).not.toHaveBeenCalled();
  });

  it("não congela a conta nem anuncia sucesso quando a gravação falha", async () => {
    mocks.salvar.mockResolvedValue({ ok: false, error: "erro_ao_gravar" });
    abrir();
    const nova = preencherNova();
    fireEvent.click(nova.getByRole("button", { name: "Salvar destino" }));
    await waitFor(() => expect(mocks.erro).toHaveBeenCalled());
    expect(nova.getByLabelText("ID da conta de destino")).not.toBeDisabled();
    expect(mocks.sucesso).not.toHaveBeenCalled();
  });

  it("recusa duplicar uma conta existente", () => {
    abrir([destino]);
    const nova = preencherNova();
    fireEvent.change(nova.getByLabelText("ID da conta de destino"), {
      target: { value: destino.googleCustomerId },
    });
    fireEvent.change(nova.getByLabelText("Ação de conversão da venda (ID)"), {
      target: { value: "77" },
    });
    expect(nova.getByRole("button", { name: "Salvar destino" })).toBeDisabled();
    expect(nova.getByRole("alert")).toHaveTextContent("Esta conta já tem um destino de venda");
  });

  it("não usa ação criada para a conta anterior depois da troca de destino", async () => {
    let terminar!: (valor: unknown) => void;
    mocks.criar.mockImplementation(
      () =>
        new Promise((resolve) => {
          terminar = resolve;
        }),
    );
    abrir();
    const nova = preencherNova();
    fireEvent.click(nova.getByRole("button", { name: "Criar no Google" }));
    await waitFor(() => expect(mocks.criar).toHaveBeenCalledOnce());
    fireEvent.change(nova.getByLabelText("ID da conta de destino"), {
      target: { value: "3334445555" },
    });
    await act(async () => terminar({ ok: true, dados: { id: "99", nome: "Outra conta" } }));
    expect(nova.getByLabelText("Ação de conversão da venda (ID)")).toHaveValue("");
  });
});
