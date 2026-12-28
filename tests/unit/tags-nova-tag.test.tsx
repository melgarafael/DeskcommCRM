/**
 * "NOVA TAG" — criar a etiqueta com nome e cor antes do primeiro uso (#5012).
 *
 * O que cada caso prende:
 *  1. Criar manda a AÇÃO `criar` pela MESMA rota do vocabulário, com o nome e a
 *     cor escolhidos — sem rota nova.
 *  2. Sem escolher, a cor é a padrão (azul).
 *  3. Sem nome, o botão não cria.
 *  4. Nome repetido (recusa `tag_ja_existe` do servidor) vira a frase que manda
 *     usar o botão Cor, e não um sucesso.
 *  5. A lista única de sugestões na tela (datalist) vem do vocabulário e passa a
 *     mostrar a etiqueta criada quando a tela a relê.
 *  6. O teto é o da etiqueta de conversa (40), não o do vocabulário (60).
 *  7. Em espanhol, a tela inteira sai em espanhol.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
const refresh = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({ toast }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

import {
  COR_PADRAO_DA_NOVA_TAG,
  ID_DAS_SUGESTOES,
  NovaTag,
  TAMANHO_MAXIMO_DA_NOVA_TAG,
} from "@/app/app/settings/tags/_nova-tag";

type Resposta = { status: number; corpo: unknown };

function servidor(escrita: Resposta = { status: 200, corpo: { data: { acao: "criar" } } }) {
  const chamada = vi.fn(async (_url: string, init?: { method?: string; body?: string }) => {
    if (!init?.method || init.method === "GET") {
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    }
    return new Response(JSON.stringify(escrita.corpo), { status: escrita.status });
  });
  vi.stubGlobal("fetch", chamada);
  return chamada;
}

function escritas(fetchMock: ReturnType<typeof servidor>) {
  return fetchMock.mock.calls
    .filter(([, init]) => (init as { method?: string } | undefined)?.method === "POST")
    .map(([, init]) => JSON.parse((init as { body: string }).body) as Record<string, unknown>);
}

function montar(sugestoes: string[] = [], idioma: "pt-BR" | "es" = "pt-BR") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tela = render(
    <QueryClientProvider client={client}>
      <NovaTag idioma={idioma} sugestoes={sugestoes} />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByTestId("nova-tag-abrir"));
  return tela;
}

function digitar(nome: string) {
  fireEvent.change(screen.getByLabelText("Nome da tag"), { target: { value: nome } });
}

beforeEach(() => {
  toast.success.mockReset();
  toast.error.mockReset();
  refresh.mockReset();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Nova tag", () => {
  it("⭐ cria pela ação `criar` do vocabulário, com o nome e a cor escolhidos", async () => {
    const fetchMock = servidor();
    montar();
    digitar("  Atacado ");
    fireEvent.click(screen.getByRole("button", { name: "Roxo" }));
    fireEvent.click(screen.getByTestId("nova-tag-criar"));

    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(escritas(fetchMock)).toEqual([{ acao: "criar", tag: "Atacado", cor: "#ab4aba" }]);
    expect(refresh).toHaveBeenCalled();
    // Depois de criar, o formulário fecha e o botão volta.
    expect(screen.getByTestId("nova-tag-abrir")).toBeTruthy();
  });

  it("sem escolher, a cor é a padrão (azul)", async () => {
    const fetchMock = servidor();
    montar();
    digitar("Cliente base");
    fireEvent.click(screen.getByTestId("nova-tag-criar"));

    await waitFor(() => expect(escritas(fetchMock)).toHaveLength(1));
    expect(escritas(fetchMock)[0]).toMatchObject({ acao: "criar", cor: COR_PADRAO_DA_NOVA_TAG });
  });

  it("nome repetido: a recusa do servidor vira a frase que manda usar o botão Cor", async () => {
    servidor({ status: 422, corpo: { error: { code: "tag_ja_existe" } } });
    montar();
    digitar("Atacado");
    fireEvent.click(screen.getByTestId("nova-tag-criar"));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Essa etiqueta já existe. Para mudar a cor dela, use o botão Cor na lista.",
      ),
    );
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("sem nome, o botão não cria", () => {
    servidor();
    montar();
    digitar("   ");
    expect((screen.getByTestId("nova-tag-criar") as HTMLButtonElement).disabled).toBe(true);
  });

  it("a recusa do servidor (403) vira a frase da tela", async () => {
    servidor({ status: 403, corpo: { error: { code: "forbidden" } } });
    montar();
    digitar("Atacado");
    fireEvent.click(screen.getByTestId("nova-tag-criar"));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Só um gerente ou administrador da organização pode mudar as etiquetas.",
      ),
    );
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("⭐ a lista única de sugestões vem do vocabulário e mostra a etiqueta criada", () => {
    servidor();
    const { rerender } = montar(["Cliente base"]);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    expect(document.querySelectorAll("datalist")).toHaveLength(1);
    const opcoes = () =>
      Array.from(document.querySelectorAll(`#${ID_DAS_SUGESTOES} option`)).map((o) =>
        o.getAttribute("value"),
      );
    expect(opcoes()).toEqual(["Cliente base"]);
    // A tela relê o vocabulário depois de criar: a etiqueta nova aparece na
    // MESMA lista, sem uma caixa de sugestões por tabela.
    rerender(
      <QueryClientProvider client={client}>
        <NovaTag idioma="pt-BR" sugestoes={["Atacado", "Cliente base"]} />
      </QueryClientProvider>,
    );
    expect(opcoes()).toContain("Atacado");
    expect(document.querySelectorAll("datalist")).toHaveLength(1);
  });

  it("o campo aceita no máximo 40 caracteres, o teto da etiqueta de conversa", () => {
    servidor();
    montar();
    expect(screen.getByLabelText("Nome da tag").getAttribute("maxlength")).toBe(
      String(TAMANHO_MAXIMO_DA_NOVA_TAG),
    );
    expect(TAMANHO_MAXIMO_DA_NOVA_TAG).toBe(40);
  });

  it("em espanhol, a tela inteira sai em espanhol", () => {
    servidor();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <NovaTag idioma="es" sugestoes={[]} />
      </QueryClientProvider>,
    );
    expect(screen.getByRole("button", { name: "Nueva etiqueta" })).toBeTruthy();
    fireEvent.click(screen.getByTestId("nova-tag-abrir"));
    expect(screen.getByLabelText("Nombre de la etiqueta")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Crear etiqueta" })).toBeTruthy();
    expect(screen.getByText("Sugerencias del vocabulario de esta organización.")).toBeTruthy();
  });
});
