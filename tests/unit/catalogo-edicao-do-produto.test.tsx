import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/api/client", () => ({ apiClient: { post: vi.fn(), patch: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
// A tradução não é o assunto deste arquivo: a chave em português é o texto.
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));

import { ProdutosClient } from "@/app/app/products/_client";
import { apiClient } from "@/lib/api/client";
import {
  corpoDaEdicao,
  rascunhoDaEdicao,
  sincronizadoDeOrigem,
} from "@/lib/catalogo/edicao-do-produto";
import type { Produto } from "@/lib/schemas/produtos";
import { toast } from "sonner";

/**
 * EDITAR O PRODUTO PELA TELA — a régua e o botão.
 *
 * Três coisas são o assunto aqui, e nenhuma delas é cosmética:
 *
 *  1. O PATCH é parcial: o corpo leva SÓ o que mudou. Mandar o formulário
 *     inteiro regrava `updated_at` e audita uma mutação que não houve.
 *  2. `origem` externa não se edita aqui: a próxima sincronização sobrescreve,
 *     então a tela abre somente leitura com o aviso de que o lugar de editar
 *     é a origem (fotos seguem livres — a integração não mexe nelas).
 *  3. A lista acompanha o volume: 550 produtos renderizam e o 501º se edita.
 *     O corte de 500 é da QUERY da página (parte 1 da issue #2135, PR #2138);
 *     o componente não tem teto nenhum, e é isto que este caso prova.
 */

const TEXTOS = { titulo: "Produtos", subtitulo: "", vazio: "vazio", vazioDica: "" };

function produto(over: Partial<Produto> = {}): Produto {
  return {
    capacidade: null,
    id: "11111111-1111-4111-8111-111111111111",
    codigo: "IP15",
    nome: "iPhone 15",
    descricao: null,
    marca: null,
    categoria: null,
    preco_cents: 24990,
    moeda: "BRL",
    custo_cents: null,
    controla_estoque: false,
    quantidade: 0,
    ativo: true,
    origem: "manual",
    imagem_url: null,
    fotos: [],
    updated_at: "2026-09-03T00:00:00.000Z",
    ...over,
  };
}

function productList(produtos: Produto[], podeEditar = true, capacidadeLigada = false) {
  return (
    <ProdutosClient
      inicial={produtos}
      total={produtos.length}
      pagina={1}
      porPagina={produtos.length}
      buscaInicial=""
      urlsDasFotos={{}}
      podeEditar={podeEditar}
      capacidadeLigada={capacidadeLigada}
      textos={TEXTOS}
    />
  );
}

function tela(produtos: Produto[], podeEditar = true, capacidadeLigada = false) {
  return render(productList(produtos, podeEditar, capacidadeLigada));
}

const semIdioma = (s: string) => s;

beforeEach(() => {
  vi.clearAllMocks();
});

describe("o corpo do PATCH leva só o que mudou", () => {
  it("preço novo entra sozinho, o resto fica de fora", () => {
    const p = produto();
    const rascunho = { ...rascunhoDaEdicao(p), preco: "299,90" };
    expect(corpoDaEdicao(rascunho, p, semIdioma)).toEqual({ corpo: { preco_cents: 29990 } });
  });

  it("texto que não dá pra ler como preço é recusado antes do servidor", () => {
    const p = produto();
    const rascunho = { ...rascunhoDaEdicao(p), preco: "abc" };
    const { corpo, erro } = corpoDaEdicao(rascunho, p, semIdioma);
    expect(corpo).toEqual({});
    expect(erro).toBe("Preço inválido. Escreva assim: 5.499,00");
  });

  it('nada mudou é corpo vazio — a rota devolveria 422 "Nada para alterar."', () => {
    const p = produto({ descricao: 'Tela 6,1"', marca: "Apple", custo_cents: 10000 });
    expect(corpoDaEdicao(rascunhoDaEdicao(p), p, semIdioma)).toEqual({ corpo: {} });
  });

  it("limpar uma campo é mudança (e vira string vazia, não some da comparação)", () => {
    const p = produto({ categoria: "Celular" });
    const rascunho = { ...rascunhoDaEdicao(p), categoria: "" };
    expect(corpoDaEdicao(rascunho, p, semIdioma)).toEqual({ corpo: { categoria: "" } });
  });
});

describe("o campo Capacidade obedece à chave da empresa", () => {
  const p = produto({ capacidade: "256GB" });

  it("desligada: nem a lista nem a edição mostram o valor guardado", async () => {
    tela([p]);
    expect(screen.queryByText(/256GB/)).toBeNull();
    fireEvent.click(screen.getByTestId("editar-IP15"));
    expect(screen.queryByTestId("edicao-capacidade")).toBeNull();
  });

  it("ligada: a lista mostra e a edição abre preenchida", async () => {
    tela([p], true, true);
    expect(screen.getByText(/256GB/)).toBeTruthy();
    fireEvent.click(screen.getByTestId("editar-IP15"));
    expect((screen.getByTestId("edicao-capacidade") as HTMLInputElement).value).toBe("256GB");
  });
});

describe("origem externa não se edita aqui", () => {
  it("manual e planilha são do CRM; nuvemshop e origem desconhecida são da integração", () => {
    expect(sincronizadoDeOrigem("manual")).toBe(false);
    expect(sincronizadoDeOrigem("planilha")).toBe(false);
    // Linha antiga sem origem: não indica fonte nenhuma, e trancar catálogo
    // legado por campo em branco seria pior que deixar editar.
    expect(sincronizadoDeOrigem("")).toBe(false);
    expect(sincronizadoDeOrigem("nuvemshop")).toBe(true);
    expect(sincronizadoDeOrigem("mercado_livre")).toBe(true);
  });
});

describe("a seção da apresentação pela IA segue a chave da empresa", () => {
  const abrirEdicao = () => fireEvent.click(screen.getByTestId("editar-IP15"));
  const telaComChave = (apresentacaoLigada?: boolean) =>
    render(
      <ProdutosClient
        inicial={[produto()]}
        total={1}
        pagina={1}
        porPagina={1}
        buscaInicial=""
        urlsDasFotos={{}}
        podeEditar
        textos={TEXTOS}
        {...(apresentacaoLigada === undefined ? {} : { apresentacaoLigada })}
      />,
    );

  it("desligada por padrão: sem a seção", () => {
    telaComChave();
    abrirEdicao();
    expect(screen.queryByTestId("apresentacao-ia")).toBeNull();
  });

  it("ligada: a seção aparece", () => {
    telaComChave(true);
    abrirEdicao();
    expect(screen.getByTestId("apresentacao-ia")).toBeTruthy();
  });
});

describe("refreshing the catalog while a product is being edited", () => {
  const original = produto({ controla_estoque: true, quantidade: 8 });
  const imported = { ...original, origem: "planilha", preco_cents: 31990, quantidade: 2 };

  function openEditor() {
    const { rerender } = tela([original]);
    fireEvent.click(screen.getByTestId("editar-IP15"));
    return (updated: Produto) => rerender(productList([updated]));
  }

  it.each([
    { field: "descricao", value: "New description", patch: { descricao: "New description" } },
    { field: "preco", value: "299,90", patch: { preco_cents: 29990 } },
  ])("sends only the intentional $field change after an import", async ({ field, value, patch }) => {
    const refresh = openEditor();
    fireEvent.change(screen.getByTestId(`edicao-${field}`), { target: { value } });
    refresh(imported);
    fireEvent.click(screen.getByTestId("salvar-edicao"));

    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(apiClient.patch).toHaveBeenCalledWith(`/api/v1/products/${original.id}`, patch);
  });

  it("does not revert imported prices or stock when the draft is untouched", () => {
    const refresh = openEditor();
    refresh(imported);
    fireEvent.click(screen.getByTestId("salvar-edicao"));

    expect(apiClient.patch).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith("Nada para alterar.");
  });

  it("switches to read-only if the refreshed product comes from an integration", () => {
    const refresh = openEditor();
    refresh({ ...original, origem: "nuvemshop" });

    expect(screen.getByTestId("aviso-sincronizado").textContent).toContain("nuvemshop");
    expect(screen.queryByTestId("salvar-edicao")).toBeNull();
  });
});

describe("stock quantities in product forms", () => {
  const tracked = produto({ controla_estoque: true, quantidade: 8 });

  it.each(["", "abc", "-1", "1,5", "1.5", "1e3", "2147483648"])("rejects %j instead of changing stock", (input) => {
    const draft = { ...rascunhoDaEdicao(tracked), quantidade: input };
    const { corpo, erro } = corpoDaEdicao(draft, tracked, semIdioma);
    expect(corpo).toEqual({});
    expect(erro).toContain("quantidade inválida");
  });

  it("keeps the saved quantity when the operator disables tracking with a hidden draft", () => {
    const draft = { ...rascunhoDaEdicao(tracked), quantidade: "3", controla_estoque: false };
    expect(corpoDaEdicao(draft, tracked, semIdioma)).toEqual({ corpo: { controla_estoque: false } });
  });

  it("keeps the editor open after a fractional quantity and accepts an explicit zero", async () => {
    tela([tracked]);
    fireEvent.click(screen.getByTestId("editar-IP15"));
    const input = screen.getByTestId("edicao-quantidade");
    fireEvent.change(input, { target: { value: "1,5" } });
    fireEvent.click(screen.getByTestId("salvar-edicao"));
    expect(apiClient.patch).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("1,5"));

    fireEvent.change(input, { target: { value: "0" } });
    fireEvent.click(screen.getByTestId("salvar-edicao"));
    await waitFor(() => expect(apiClient.patch).toHaveBeenCalledWith(`/api/v1/products/${tracked.id}`, { quantidade: 0 }));
  });

  it("blocks invalid stock on creation until the operator corrects it", async () => {
    tela([tracked]);
    fireEvent.click(screen.getByTestId("novo-produto"));
    fireEvent.change(screen.getByTestId("produto-codigo"), { target: { value: "P2" } });
    fireEvent.change(screen.getByTestId("produto-nome"), { target: { value: "Coffee" } });
    fireEvent.change(screen.getByTestId("produto-preco"), { target: { value: "12" } });
    const input = screen.getByLabelText("Quantidade");
    fireEvent.change(input, { target: { value: "abc" } });
    fireEvent.click(screen.getByTestId("salvar-produto"));
    expect(apiClient.post).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("abc"));

    fireEvent.change(input, { target: { value: " 24 " } });
    fireEvent.click(screen.getByTestId("salvar-produto"));
    await waitFor(() =>
      expect(apiClient.post).toHaveBeenCalledWith("/api/v1/products", expect.objectContaining({ quantidade: 24 })),
    );
  });
});

describe("o botão Editar", () => {
  it("abre preenchido com a linha e grava só o preço que mudou", async () => {
    const p = produto();
    tela([p]);

    fireEvent.click(screen.getByTestId("editar-IP15"));
    expect((screen.getByTestId("edicao-preco") as HTMLInputElement).value).toBe("249,90");

    fireEvent.change(screen.getByTestId("edicao-preco"), { target: { value: "299,90" } });
    fireEvent.click(screen.getByTestId("salvar-edicao"));

    await waitFor(() =>
      expect(apiClient.patch).toHaveBeenCalledWith(`/api/v1/products/${p.id}`, {
        preco_cents: 29990,
      }),
    );
    expect(apiClient.patch).toHaveBeenCalledTimes(1);
    expect(toast.success).toHaveBeenCalledWith("Produto atualizado");
  });

  it("produto sincronizado abre somente leitura, com o aviso da origem", () => {
    tela([produto({ origem: "nuvemshop" })]);

    fireEvent.click(screen.getByTestId("editar-IP15"));

    expect(screen.getByTestId("aviso-sincronizado").textContent).toContain("nuvemshop");
    expect((screen.getByTestId("edicao-preco") as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByTestId("edicao-nome") as HTMLInputElement).disabled).toBe(true);
    // Sem botão de salvar não existe caminho para gravar pela API.
    expect(screen.queryByTestId("salvar-edicao")).toBeNull();
    expect(apiClient.patch).not.toHaveBeenCalled();
  });

  it("sem mudança nenhuma não chama a API", async () => {
    tela([produto()]);

    fireEvent.click(screen.getByTestId("editar-IP15"));
    fireEvent.click(screen.getByTestId("salvar-edicao"));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Nada para alterar."));
    expect(apiClient.patch).not.toHaveBeenCalled();
  });

  it("550 produtos: a lista renderiza todos e o 501º edita", async () => {
    const catalogo = Array.from({ length: 550 }, (_, i) =>
      produto({
        id: `p${i + 1}`,
        codigo: `P${i + 1}`,
        nome: `Produto ${i + 1}`,
        preco_cents: 1000 * (i + 1),
      }),
    );
    const { container } = tela(catalogo);

    expect(container.querySelectorAll('[data-testid^="produto-"]').length).toBe(550);
    expect(screen.getByText("Produto 550")).toBeTruthy();

    fireEvent.click(screen.getByTestId("editar-P550"));
    fireEvent.change(screen.getByTestId("edicao-preco"), { target: { value: "10,00" } });
    fireEvent.click(screen.getByTestId("salvar-edicao"));

    await waitFor(() =>
      expect(apiClient.patch).toHaveBeenCalledWith("/api/v1/products/p550", { preco_cents: 1000 }),
    );
  });
});
