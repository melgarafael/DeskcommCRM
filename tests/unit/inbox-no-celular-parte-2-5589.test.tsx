/**
 * INBOX NO CELULAR, PARTE 2 (#5589): CARTÃO COMPACTO, TOQUE LONGO E DIAS.
 *
 * ─── O que ficou fora do #5474, e por que este arquivo existe ───────────────
 *
 * O #5474 entregou o TOPO do Inbox no celular (abas em uma linha, filtros em
 * gaveta). A lista continuou com o desenho de computador: até quatro etiquetas
 * (que quebram em duas linhas), caixa de seleção visível em todo cartão e
 * nenhuma separação por dia. Em 414 px isso devolve quatro conversas por tela,
 * quando o mockup da #5465 mostra seis ou sete.
 *
 * Este teste prende as três fatias que devolvem esse espaço e que foram
 * entregues juntas:
 *
 *   1. **cartão compacto** — abaixo do `md`, no máximo DUAS etiquetas; as
 *      demais viram `+N` (o contrato do #3649/#5212 continua de pé, só muda o
 *      limite no celular) e a faixa nunca quebra em duas linhas;
 *   2. **seleção por toque longo** — a caixa e o "Selecionar todas" saem da
 *      vista até o modo seleção; ~450 ms de toque entram no modo e já marcam o
 *      cartão tocado, sem abrir a conversa; a caixa continua no DOM e
 *      alcançável por foco de teclado;
 *   3. **separadores Hoje / Ontem / data** — um rótulo antes do primeiro
 *      cartão de cada dia, só abaixo do `md`.
 *
 * ─── O que o jsdom pode provar, e o que não pode ────────────────────────────
 *
 * O jsdom não tem motor de layout: medir "seis cartões na tela" aqui devolveria
 * zero em tudo. O que se prende é a ESTRUTURA que produz a altura menor: as
 * classes que escondem a 3ª etiqueta e a caixa fora do modo, o limite do `+N`,
 * o temporizador do toque longo e os rótulos dos dias. A contagem de cartões em
 * 414 × 896 é prova de browser real (Playwright), do mantenedor.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

import { ConversationListItem } from "@/components/inbox/ConversationListItem";
import { conversaDeExemplo } from "@/components/inbox/__fixtures__/conversa";
import type {
  ConversationsFilters,
  ConversationWithContact,
} from "@/hooks/inbox/useConversationsRealtime";

vi.mock("@/hooks/channels/useChannelSessions", () => ({
  useChannelSessions: () => ({ data: [] }),
}));
vi.mock("@/hooks/ai/useAutomaticoAtivo", () => ({
  useAutomaticoAtivo: () => ({ data: false }),
}));

const { ConversationList } = await import("@/components/inbox/ConversationList");

const BASE = conversaDeExemplo.conversation;

/** Conversa mínima com id, instante da última mensagem e etiquetas do contato. */
function conversa(
  id: string,
  quando: string | null = BASE.last_message_at,
  tags: string[] = [],
): ConversationWithContact {
  return {
    ...BASE,
    id,
    last_message_at: quando,
    tags: [],
    contacts: { ...BASE.contacts!, tags },
  };
}

function listaFalsa(items: ConversationWithContact[]) {
  return {
    data: { pages: [{ data: items }] },
    isPending: false,
    isError: false,
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
    refetch: vi.fn(),
  } as never;
}

function comQuery(ui: ReactNode) {
  return render(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);
}

function montarLista(items: ConversationWithContact[], extras: Record<string, unknown> = {}) {
  return comQuery(
    <ConversationList
      listQuery={listaFalsa(items)}
      filters={{} as ConversationsFilters}
      selectedId={null}
      onSelect={() => undefined}
      {...extras}
    />,
  );
}

/** O botão da linha é o único elemento com `data-conversation-id`. */
function linhaDaConversa(): HTMLElement {
  const el = document.querySelector<HTMLElement>("[data-conversation-id]");
  if (!el) throw new Error("não achei o botão da conversa (data-conversation-id)");
  return el;
}

beforeEach(() => {
  vi.useFakeTimers();
  // 06/12/2026 15:00 no fuso da máquina: as datas dos casos são montadas no
  // mesmo fuso local, então o teste não depende de UTC nem do relógio real.
  vi.setSystemTime(new Date(2026, 11, 6, 15, 0, 0));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("cartão compacto no celular (#5589 — fatia 1)", () => {
  const ETIQUETAS = ["vip", "obra", "boleto", "vistoria", "retorno"];

  it("abaixo do md cabem DUAS etiquetas; a terceira em diante some por CSS", () => {
    render(
      <ConversationListItem
        conversation={conversa("conv-tags", BASE.last_message_at, ETIQUETAS)}
        isSelected={false}
        onSelect={() => undefined}
      />,
    );

    const chips = ETIQUETAS.slice(0, 4).map((nome) => screen.getByText(nome));
    // As duas primeiras ficam visíveis nas duas larguras.
    for (const chip of chips.slice(0, 2)) {
      expect(chip.className, `a etiqueta "${chip.textContent}" sumiu também no computador`).not.toContain(
        "max-md:hidden",
      );
    }
    // Da terceira em diante, o celular esconde — é o que impede a quebra em
    // duas linhas que o relato mediu em boa parte dos cartões.
    for (const chip of chips.slice(2)) {
      expect(
        chip.className,
        `a etiqueta "${chip.textContent}" continua visível no celular: a faixa volta a quebrar em duas linhas`,
      ).toContain("max-md:hidden");
    }
    // A quinta já era o "+N" do computador (teto 4, #5212) e continua fora do
    // DOM; no celular ela também está no "+N", agora com as outras duas.
    expect(screen.queryByText("retorno")).toBeNull();
  });

  it('o "+N" do celular conta o que foi escondido, e o do computador continua contando 4', () => {
    render(
      <ConversationListItem
        conversation={conversa("conv-tags", BASE.last_message_at, ETIQUETAS)}
        isSelected={false}
        onSelect={() => undefined}
      />,
    );

    const noCelular = screen.getByTestId("tags-a-mais-no-celular");
    // Cinco etiquetas, duas visíveis no celular → "+3", com o nome das três
    // escondidas no `title` (o mesmo contrato do #3649).
    expect(noCelular.textContent).toBe("+3");
    expect(noCelular.className.split(/\s+/)).toContain("md:hidden");
    expect(noCelular.getAttribute("title")).toBe("boleto, vistoria, retorno");

    const noComputador = screen.getByTestId("tags-a-mais");
    // No computador o teto continua 4 (#5212): uma escondida.
    expect(noComputador.textContent).toBe("+1");
    expect(noComputador.className.split(/\s+/)).toContain("max-md:hidden");
    expect(noComputador.getAttribute("title")).toBe("retorno");
  });

  it("a faixa de etiquetas não quebra abaixo do md", () => {
    render(
      <ConversationListItem
        conversation={conversa("conv-tags", BASE.last_message_at, ETIQUETAS)}
        isSelected={false}
        onSelect={() => undefined}
      />,
    );

    const faixa = screen.getByTestId("faixa-de-etiquetas");
    const classes = faixa.className.split(/\s+/);
    expect(classes, "a faixa voltou a quebrar no celular (flex-wrap sem teto de uma linha)").toContain(
      "max-md:flex-nowrap",
    );
    expect(classes).toContain("max-md:overflow-hidden");
  });

  it("com duas etiquetas não aparece +N nenhum", () => {
    render(
      <ConversationListItem
        conversation={conversa("conv-tags", BASE.last_message_at, ["vip", "obra"])}
        isSelected={false}
        onSelect={() => undefined}
      />,
    );

    expect(screen.queryByTestId("tags-a-mais-no-celular")).toBeNull();
    expect(screen.queryByTestId("tags-a-mais")).toBeNull();
  });
});

describe("seleção por toque longo no celular (#5589 — fatia 2)", () => {
  it("450 ms de toque entram no modo e marcam o cartão, sem abrir a conversa", () => {
    const aoToqueLongo = vi.fn();
    const aoAbrir = vi.fn();
    render(
      <ConversationListItem
        conversation={conversa("conv-toque")}
        isSelected={false}
        onSelect={aoAbrir}
        onToqueLongo={aoToqueLongo}
      />,
    );

    const botao = linhaDaConversa();
    fireEvent.pointerDown(botao, { pointerType: "touch" });
    // Ainda não: meio segundo é o que separa o toque do toque longo.
    act(() => vi.advanceTimersByTime(449));
    expect(aoToqueLongo).not.toHaveBeenCalled();

    act(() => vi.advanceTimersByTime(1));
    expect(aoToqueLongo, "o toque longo não entrou no modo seleção").toHaveBeenCalledWith("conv-toque");

    // O clique que o navegador dispara ao soltar o dedo NÃO abre a conversa.
    fireEvent.pointerUp(botao);
    fireEvent.click(botao);
    expect(aoAbrir, "o toque longo abriu a conversa além de marcar").not.toHaveBeenCalled();
  });

  it("toque curto continua abrindo a conversa", () => {
    const aoToqueLongo = vi.fn();
    const aoAbrir = vi.fn();
    render(
      <ConversationListItem
        conversation={conversa("conv-toque")}
        isSelected={false}
        onSelect={aoAbrir}
        onToqueLongo={aoToqueLongo}
      />,
    );

    const botao = linhaDaConversa();
    fireEvent.pointerDown(botao, { pointerType: "touch" });
    act(() => vi.advanceTimersByTime(200));
    fireEvent.pointerUp(botao);
    fireEvent.click(botao);

    expect(aoToqueLongo).not.toHaveBeenCalled();
    expect(aoAbrir).toHaveBeenCalledWith("conv-toque");
  });

  it("a lista encaminha o toque longo para quem liga o modo seleção", () => {
    const aoToqueLongo = vi.fn();
    montarLista([conversa("conv-1")], { onToqueLongoSelecao: aoToqueLongo });

    fireEvent.pointerDown(linhaDaConversa(), { pointerType: "touch" });
    act(() => vi.advanceTimersByTime(450));

    expect(aoToqueLongo).toHaveBeenCalledWith("conv-1");
  });

  it("sem modo seleção, a caixa e o 'Selecionar todas' não se anunciam no toque", () => {
    montarLista([conversa("conv-1")], {
      selecionados: new Set<string>(),
      onAlternarSelecao: () => undefined,
      onSelecionarTodosVisiveis: () => undefined,
    });

    const caixa = screen.getByTestId("selecao-em-lote-conv-1");
    // `pointer-coarse:opacity-100` (a regra do #5472) mostrava a caixa em todo
    // cartão de celular e tablet. O #5589 troca a porta: o modo seleção, que o
    // toque longo liga, é o que revela as caixas.
    expect(caixa.className.split(/\s+/), "a caixa voltou a aparecer em todo cartão do celular").not.toContain(
      "pointer-coarse:opacity-100",
    );
    // No tablet (`md:` para cima, sem hover) a caixa segue à vista (#5472).
    expect(caixa.className.split(/\s+/)).toContain("md:pointer-coarse:opacity-100");
    expect(caixa.className).toContain("group-data-[selecionando]/lista:opacity-100");

    const cabecalho = screen.getByTestId("selecionar-todas-visiveis").parentElement!;
    expect(cabecalho.className.split(/\s+/)).not.toContain("pointer-coarse:opacity-100");
    expect(cabecalho.className.split(/\s+/)).toContain("md:pointer-coarse:opacity-100");
    expect(cabecalho.className).toContain("group-data-[selecionando]/lista:opacity-100");
  });

  it("com seleção em curso, o toque curto em OUTRO cartão alterna a marca e não abre", () => {
    // Medido na tela (375 px, toque): com a seleção ligada, o toque no corpo de
    // outro cartão abria a conversa e escondia a seleção; só a caixa de 16 px
    // alternava. Aqui o toque é a porta, como em todo modo seleção de celular.
    const aoAlternar = vi.fn();
    const aoAbrir = vi.fn();
    montarLista([conversa("conv-1"), conversa("conv-2")], {
      onSelect: aoAbrir,
      selecionados: new Set(["conv-1"]),
      onAlternarSelecao: aoAlternar,
      onToqueLongoSelecao: () => undefined,
    });

    const outra = document.querySelector<HTMLElement>('[data-conversation-id="conv-2"]')!;
    fireEvent.pointerDown(outra, { pointerType: "touch" });
    act(() => vi.advanceTimersByTime(120));
    fireEvent.pointerUp(outra, { pointerType: "touch" });
    fireEvent.click(outra);

    expect(aoAbrir, "o toque curto abriu a conversa com a seleção em curso").not.toHaveBeenCalled();
    expect(aoAlternar).toHaveBeenCalledWith("conv-2");
  });

  it("com seleção em curso, o clique de MOUSE e o Enter seguem abrindo (o computador não muda)", () => {
    const aoAlternar = vi.fn();
    const aoAbrir = vi.fn();
    montarLista([conversa("conv-1"), conversa("conv-2")], {
      onSelect: aoAbrir,
      selecionados: new Set(["conv-1"]),
      onAlternarSelecao: aoAlternar,
      onToqueLongoSelecao: () => undefined,
    });

    const outra = document.querySelector<HTMLElement>('[data-conversation-id="conv-2"]')!;
    fireEvent.pointerDown(outra, { pointerType: "mouse" });
    fireEvent.pointerUp(outra, { pointerType: "mouse" });
    fireEvent.click(outra);
    // Teclado: o navegador dispara `click` sem `pointerdown` antes.
    fireEvent.click(outra);

    expect(aoAlternar).not.toHaveBeenCalled();
    expect(aoAbrir).toHaveBeenCalledTimes(2);
  });

  it("com uma conversa marcada, a lista publica o modo e as caixas aparecem", () => {
    montarLista([conversa("conv-1")], {
      selecionados: new Set(["conv-1"]),
      onAlternarSelecao: () => undefined,
      onSelecionarTodosVisiveis: () => undefined,
    });

    const lista = screen.getByTestId("selecao-em-lote-conv-1").closest(".group\\/lista") as HTMLElement;
    expect(lista.hasAttribute("data-selecionando")).toBe(true);
  });
});

describe("separadores Hoje / Ontem / data (#5589 — fatia 4)", () => {
  const HOJE_CEDO = new Date(2026, 11, 6, 8, 0, 0).toISOString();
  const HOJE_TARDE = new Date(2026, 11, 6, 10, 0, 0).toISOString();
  const ONTEM = new Date(2026, 11, 5, 9, 0, 0).toISOString();
  const ANTES = new Date(2026, 11, 3, 9, 0, 0).toISOString();

  it("um rótulo por dia, antes do primeiro cartão daquele dia — e só abaixo do md", () => {
    montarLista([
      conversa("conv-hoje-tarde", HOJE_TARDE),
      conversa("conv-hoje-cedo", HOJE_CEDO),
      conversa("conv-ontem", ONTEM),
      conversa("conv-antes", ANTES),
    ]);

    const hoje = screen.getByTestId("separador-de-dia-conv-hoje-tarde");
    expect(hoje.textContent).toBe("Hoje");
    // O segundo cartão de hoje NÃO repete o cabeçalho.
    expect(screen.queryByTestId("separador-de-dia-conv-hoje-cedo")).toBeNull();

    expect(screen.getByTestId("separador-de-dia-conv-ontem").textContent).toBe("Ontem");

    const antes = screen.getByTestId("separador-de-dia-conv-antes");
    // "seg., 03/12" no idioma da sessão (date-fns), com o dia da semana e a
    // data — é o que o mockup da #5465 mostra.
    expect(antes.textContent).toContain("03/12");
    expect(antes.textContent).toMatch(/\p{L}/u);

    // O computador não muda: o separador é do celular.
    expect(hoje.className.split(/\s+/)).toContain("md:hidden");
  });

  it("na Fila o dia é o da ESPERA, a régua que ordena a aba — não a última mensagem", () => {
    // A Fila vem ordenada por `awaiting_since`. Duas conversas que esperam
    // desde ontem, uma delas com mensagem nova hoje: pela última mensagem a
    // lista diria "Ontem", "Hoje", "Ontem"; pela espera, um "Ontem" só.
    const naFila = (id: string, espera: string, ultima: string) => ({
      ...conversa(id, ultima),
      awaiting_since: espera,
    });
    comQuery(
      <ConversationList
        listQuery={listaFalsa([
          naFila("fila-1", ONTEM, ONTEM),
          naFila("fila-2", ONTEM, HOJE_TARDE),
          naFila("fila-3", ONTEM, ONTEM),
        ])}
        filters={{ comando: ["aguardando"] } as unknown as ConversationsFilters}
        selectedId={null}
        onSelect={() => undefined}
      />,
    );

    expect(screen.getByTestId("separador-de-dia-fila-1").textContent).toBe("Ontem");
    expect(screen.queryByTestId("separador-de-dia-fila-2")).toBeNull();
    expect(screen.queryByTestId("separador-de-dia-fila-3")).toBeNull();
  });

  it("lista de um dia só ganha um cabeçalho, não um por cartão", () => {
    montarLista([conversa("conv-1", HOJE_TARDE), conversa("conv-2", HOJE_CEDO)]);

    expect(screen.getByTestId("separador-de-dia-conv-1")).toBeTruthy();
    expect(screen.queryByTestId("separador-de-dia-conv-2")).toBeNull();
  });
});
