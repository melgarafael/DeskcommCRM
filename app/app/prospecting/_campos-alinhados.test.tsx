import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import userEvent from "@testing-library/user-event";

/**
 * Regressão do PR "campos alinhados": a Prospecção trocou rótulo + input + `<p>` à
 * mão por Field/InputAction/CheckboxField. O comportamento não pode mudar.
 */

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiClient: api }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (text: string) => text }));

import { ProspectingClient } from "./_client";

function dados(configured: boolean) {
  return {
    configured,
    campaigns: [],
    candidates: [],
    agents: [],
    personalizacao: {
      vendedor_nome: "",
      vendedor_apresentacao: "",
      vendedor_diferencial: "",
      vocabulario: {},
    },
    channels: [],
    stages: [],
  };
}

function abrir() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ProspectingClient />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  api.get.mockImplementation(async () => ({ data: dados(true) }));
  api.post.mockResolvedValue({ data: {} });
  api.patch.mockResolvedValue({ data: {} });
});
afterEach(cleanup);

describe("Prospecção: chave da Apify (InputAction)", () => {
  it("sem chave configurada o formulário aparece; o rótulo liga ao input e o botão nasce desabilitado", async () => {
    api.get.mockImplementation(async () => ({ data: dados(false) }));
    abrir();
    const campo = await screen.findByLabelText("Chave da Apify");
    expect(campo).toHaveAttribute("id", "prospecting-key");
    expect(campo).toHaveAttribute("aria-describedby", "prospecting-key-descricao");
    expect(document.getElementById("prospecting-key-descricao")).toHaveTextContent(
      "A chave fica cifrada no servidor",
    );
    expect(screen.getByRole("button", { name: "Salvar chave" })).toBeDisabled();
  });

  it("digitar a chave e salvar chama a ação 'configure' com o valor digitado", async () => {
    api.get.mockImplementation(async () => ({ data: dados(false) }));
    abrir();
    const campo = await screen.findByLabelText("Chave da Apify");
    await userEvent.type(campo, "apify_api_valor_digitado");
    const botao = screen.getByRole("button", { name: "Salvar chave" });
    expect(botao).toBeEnabled();
    expect(botao).toHaveAttribute("type", "submit");
    await userEvent.click(botao);
    await waitFor(() => expect(api.post).toHaveBeenCalled());
    expect(api.post).toHaveBeenCalledWith("/api/v1/prospecting", {
      action: "configure",
      api_key: "apify_api_valor_digitado",
    });
  });

  it("Enter no campo também envia (o botão continua sendo o submit do form)", async () => {
    api.get.mockImplementation(async () => ({ data: dados(false) }));
    abrir();
    const campo = await screen.findByLabelText("Chave da Apify");
    await userEvent.type(campo, "apify_api_via_enter{Enter}");
    await waitFor(() => expect(api.post).toHaveBeenCalled());
    expect(api.post.mock.calls[0]![1]).toMatchObject({ action: "configure", api_key: "apify_api_via_enter" });
  });

  it("chave com menos de 10 caracteres não chama a ação (minLength do navegador)", async () => {
    api.get.mockImplementation(async () => ({ data: dados(false) }));
    abrir();
    const campo = (await screen.findByLabelText("Chave da Apify")) as HTMLInputElement;
    await userEvent.type(campo, "curta");
    expect(campo).toHaveAttribute("minlength", "10");
    expect(campo).toBeRequired();
  });
});

describe("Prospecção: formulário de busca (Field, FieldRow, CheckboxField)", () => {
  it("rótulos de limite e teto continuam ligados aos inputs de id estável", async () => {
    abrir();
    const limite = await screen.findByLabelText("Até quantas empresas");
    const teto = screen.getByLabelText("Teto da busca (US$)");
    expect(limite).toHaveAttribute("id", "prospecting-limit");
    expect(teto).toHaveAttribute("id", "prospecting-budget");
  });

  it("os checkboxes da busca enviam os mesmos valores no pedido (enriquecer, avaliar, prévia)", async () => {
    abrir();
    const enriquecer = await screen.findByLabelText(
      "Enriquecer com e-mails comerciais e redes encontradas no site",
    );
    const avaliar = screen.getByLabelText("Avaliar o site de cada empresa automaticamente");
    const previa = screen.getByLabelText(
      "Gerar a prévia da mensagem automaticamente (consome crédito de IA)",
    );
    for (const c of [enriquecer, avaliar, previa]) expect(c).toHaveAttribute("type", "checkbox");
    const inicialEnriquecer = (enriquecer as HTMLInputElement).checked;
    fireEvent.click(enriquecer);
    expect((enriquecer as HTMLInputElement).checked).toBe(!inicialEnriquecer);

    // clicar no texto do rótulo alterna o mesmo controle
    fireEvent.click(screen.getByText("Avaliar o site de cada empresa automaticamente"));
    expect(avaliar).not.toBeChecked();
    expect(previa).toBeDisabled();
    expect(previa).not.toBeChecked();
    fireEvent.click(screen.getByText("Avaliar o site de cada empresa automaticamente"));
    expect(avaliar).toBeChecked();
    expect(previa).toBeEnabled();

    fireEvent.change(screen.getByLabelText("Público ou segmento"), { target: { value: "clínicas" } });
    fireEvent.change(screen.getByLabelText("Cidade ou região"), { target: { value: "Sorocaba, SP" } });
    fireEvent.click(screen.getByRole("button", { name: "Buscar empresas" }));
    await waitFor(() => expect(api.post).toHaveBeenCalled());
    const corpo = JSON.stringify(api.post.mock.calls[0]);
    expect(corpo).toContain('"avaliar_site":true');
    expect(corpo).toContain('"gerar_previa":true');
    expect(corpo).toContain(`"enrich":${!inicialEnriquecer}`);
  });
});

describe("Prospecção: seletor segmentado 'Como trazer as empresas'", () => {
  it("alterna entre Google Maps e planilha, com aria-selected e painéis coerentes", async () => {
    abrir();
    const maps = await screen.findByRole("tab", { name: "Buscar no Google Maps" });
    const csv = screen.getByRole("tab", { name: "Usar minha planilha" });
    expect(maps).toHaveAttribute("aria-selected", "true");
    expect(csv).toHaveAttribute("aria-selected", "false");
    expect(document.getElementById("prospecting-painel-maps")).not.toHaveAttribute("hidden");
    await userEvent.click(csv);
    expect(csv).toHaveAttribute("aria-selected", "true");
    expect(maps).toHaveAttribute("aria-selected", "false");
    expect(document.getElementById("prospecting-painel-maps")).toHaveAttribute("hidden");
    await userEvent.click(maps);
    expect(maps).toHaveAttribute("aria-selected", "true");
    expect(document.getElementById("prospecting-painel-maps")).not.toHaveAttribute("hidden");
  });

  it("os dois botões continuam type=button (não enviam formulário)", async () => {
    abrir();
    for (const nome of ["Buscar no Google Maps", "Usar minha planilha"]) {
      expect(await screen.findByRole("tab", { name: nome })).toHaveAttribute("type", "button");
    }
  });
});
