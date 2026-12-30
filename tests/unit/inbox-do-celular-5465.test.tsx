/**
 * O TOPO DO INBOX NO CELULAR PARA DE COMER METADE DA TELA (#5465).
 *
 * ─── O defeito, como ele foi descrito ──────────────────────────────────────
 *
 * Em 390px, antes da primeira conversa: o botão "Iniciar conversa" (faixa
 * larga), a busca com dois chips ("Não lidos" e "Grupos") na mesma linha, mais
 * DUAS linhas de seletores (número, etiqueta, atendente e fila) e as abas
 * quebradas em duas linhas — com o contador colado no rótulo ("Automático12"),
 * em número tabular do mesmo peso do nome. A lista começava cortada.
 *
 * A decisão de produto está nos comentários da issue: quatro abas de trabalho
 * em UMA linha (nada de rolagem horizontal — a rolagem já foi tentada no #2745
 * e escondia "Arquivadas"), o histórico num menu ao lado, e os filtros numa
 * gaveta inferior.
 *
 * ─── O que a prova pela tela reprovou na primeira versão ──────────────────
 *
 * Medido no celular (Playwright, banco fresco): a 320 px, "Automático",
 * "Minhas" e "Todas" cortavam com «…» — colunas IGUAIS de 46 px, e a linha
 * perdia ~60 px para DOIS gatilhos «⋯» lado a lado (o menu das abas do #3313
 * e o de situação). E a gaveta, um `div` fixo feito à mão, não fechava com Esc
 * e deixava o 7º Tab sair para a lista. Os dois blocos abaixo ("um menu só" e
 * "a gaveta é um diálogo") prendem o conserto.
 *
 * ─── O que este teste prova, e o que NÃO prova ─────────────────────────────
 *
 * O jsdom não tem motor de layout: medir "metade da tela" aqui devolveria zero
 * em tudo e passaria por ausência de motor — o pior verde que existe. O que se
 * prende aqui é a ESTRUTURA que produz a altura menor, e ela é textual:
 *
 *   - a faixa é `flex-nowrap` com largura natural abaixo do `md` (uma linha)
 *     e continua `flex-wrap` acima (a catraca do #2745 segue de pé);
 *   - no celular a linha tem UM gatilho de menu, não dois;
 *   - só quatro abas aparecem na linha; as três de histórico existem na mesma
 *     árvore, escondidas por CSS e alcançáveis pelo menu de situação;
 *   - os filtros moram num `Sheet` (diálogo Radix): fechado não existe na
 *     árvore; aberto tem nome, prende o foco e fecha com Esc;
 *   - o contador virou selo (não texto solto).
 *
 * A altura e a largura em pixel são assunto de browser real (Playwright); aqui
 * a sabotagem que reprova é voltar o layout: colunas iguais, as sete abas na
 * linha, o segundo gatilho de volta ou a gaveta feita à mão deixam este
 * arquivo vermelho.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

import {
  InboxFilters,
  abasDoCelular,
  contarFiltrosAtivos,
  type InboxFiltersValue,
} from "@/components/inbox/InboxFilters";
import { BotaoIniciarConversa } from "@/components/inbox/PainelIniciarConversa";

vi.mock("@/hooks/inbox/useMinhasNaoLidas", () => ({
  useMinhasNaoLidas: () => ({ data: 0 }),
}));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({
    activeOrg: { orgId: "org-1", name: "Org", role: "manager", visibility_mode: "all" },
    user: { id: "user-1" },
  }),
  usePermission: () => true,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/app/inbox",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/hooks/channels/useChannelSessions", () => ({
  channelLabel: (c: { display_name: string }) => c.display_name,
  useChannelSessions: () => ({
    data: [
      { id: "canal-1", display_name: "Ana · Corretora" },
      { id: "canal-2", display_name: "Marcos" },
    ],
  }),
}));
vi.mock("@/hooks/inbox/useConversationTags", () => ({
  useConversationTagVocabulary: () => ({ data: [] }),
}));
vi.mock("@/hooks/contacts/useContactTagVocabulary", () => ({
  useContactTagVocabulary: () => ({ data: [] }),
}));
vi.mock("@/app/actions/inbox/abasDaInbox", () => ({ salvarAbasDaInbox: vi.fn() }));
vi.mock("@/hooks/inbox/useConversationCounts", () => ({
  useConversationCounts: () => ({
    data: { fila: 47, automatico: 12, mine: 8, all: 130, closed: 25, archived: 9, pessoal: 3 },
  }),
}));

const VALUE: InboxFiltersValue = { tab: "ai", search: "", onlyUnread: false };

const FILAS = [
  { id: "fila-1", name: "Plantão", color: "#2e7d32" },
  { id: "fila-2", name: "Retomada", color: null },
] as never;

afterEach(cleanup);

function comQuery(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

function faixa(): HTMLElement {
  return screen.getByRole("tablist");
}

describe("faixa de abas — uma linha no celular (#5465)", () => {
  it("abaixo do `md` a faixa é UMA linha de largura natural, sem rolagem", () => {
    comQuery(<InboxFilters value={VALUE} onChange={() => {}} />);
    const classes = faixa().className.split(/\s+/);
    // O que faz a linha ser UMA: `flex-nowrap`. `flex-wrap` sozinho (o desenho
    // do computador) quebrava sete abas em duas linhas em 390px.
    expect(classes, "a faixa voltou a quebrar no celular: as abas descem para duas linhas").toContain(
      "max-md:flex-nowrap",
    );
    // Colunas IGUAIS foram medidas a 320 px: 46 px por aba, «Autom…» cortado
    // enquanto "Fila" sobrava. Largura natural dá a cada aba o que o rótulo pede.
    expect(classes, "colunas iguais de volta: «Automático» corta a 320 px").not.toContain("max-md:grid-cols-4");
    for (const aba of screen.getAllByRole("tab")) {
      expect(aba.className.split(/\s+/)).not.toContain("max-md:w-full");
    }
    // Sem rolagem: foi a tentativa do #2745 e escondia "Arquivadas" atrás da seta.
    expect(classes).not.toContain("max-md:overflow-x-auto");
    // O computador não mudou: a coluna da lista ainda quebra em vez de esconder.
    expect(classes, "`flex-wrap` sumiu do desktop: o #2745 volta a cortar abas em 1280px").toContain(
      "flex-wrap",
    );
    expect(classes).toContain("gap-x-1");
  });

  it("quatro abas na linha, três na gaveta de situação — e as sete continuam na árvore", () => {
    comQuery(<InboxFilters value={VALUE} onChange={() => {}} />);
    const abas = screen.getAllByRole("tab");
    // A guarda de vacuidade: a saída fácil para "não cabe" seria APAGAR aba.
    expect(abas).toHaveLength(7);

    const naLinha = abas.filter((a) => !a.className.includes("max-md:hidden"));
    const naGaveta = abas.filter((a) => a.className.includes("max-md:hidden"));

    expect(naLinha.map((a) => a.textContent?.replace(/\s+/g, ""))).toEqual([
      "Automático12",
      "Fila47",
      "Minhas8",
      "Todas130",
    ]);
    // As de histórico não somem: são escondidas por CSS e listadas no menu de
    // situação, com contador. `hidden` aqui é a classe, não `display:none`
    // inline — quem as traz de volta no telefone é o menu, não a rolagem.
    expect(naGaveta.map((a) => a.textContent?.match(/^[^\d]+/)?.[0])).toEqual([
      "Fechadas",
      "Arquivadas",
      "Pessoal",
    ]);
  });

  it("com uma aba de histórico aberta, o menu diz onde a pessoa está", () => {
    comQuery(<InboxFilters value={{ ...VALUE, tab: "archived" }} onChange={() => {}} />);
    // `?filter=archived` no telefone: sem isto, a linha de quatro abas aparece
    // sem nenhuma marcada e ninguém sabe de onde veio a lista.
    const botao = screen.getByTestId("menu-de-situacao");
    expect(botao.textContent).toContain("Arquivadas");
    expect(botao).toHaveAccessibleName("Arquivadas · Situação e abas");
  });

  it("o contador é um selo, não número solto ao lado do rótulo", () => {
    comQuery(<InboxFilters value={VALUE} onChange={() => {}} />);
    const aba = screen.getByRole("tab", { name: /Automático/ });
    const contador = within(aba).getByText("12");
    const classes = contador.className.split(/\s+/);
    expect(classes, "o contador voltou a ser texto solto: a aba lê como 'Automático12'").toContain(
      "rounded-full",
    );
    expect(classes).toContain("text-xs");
    // O texto não mudou — quem conta continua contando a mesma coisa.
    expect(contador.textContent).toBe("12");
  });

  it("clicar numa aba de histórico continua trocando o filtro", () => {
    const onChange = vi.fn();
    comQuery(<InboxFilters value={VALUE} onChange={onChange} />);
    fireEvent.mouseDown(screen.getByRole("tab", { name: /Arquivadas/ }));
    expect(onChange).toHaveBeenCalledWith({ ...VALUE, tab: "archived" });
  });
});

describe("um menu só na linha do celular (#5465)", () => {
  /**
   * Os botões da linha das abas que EXISTEM abaixo do `md`: tudo o que não é
   * aba e não está escondido por `max-md:hidden`. O jsdom não aplica CSS, então
   * a régua é a classe — a mesma que o browser usa para esconder.
   */
  function gatilhosDaLinhaNoCelular(): HTMLElement[] {
    const linha = faixa().parentElement!;
    return Array.from(linha.querySelectorAll<HTMLElement>("button")).filter((b) => {
      if (b.getAttribute("role") === "tab") return false;
      return !b.className.split(/\s+/).includes("max-md:hidden");
    });
  }

  it("um gatilho, não dois: o «⋯» do #3313 sai da linha do celular", () => {
    comQuery(<InboxFilters value={VALUE} onChange={() => {}} />);
    const gatilhos = gatilhosDaLinhaNoCelular();
    // Eram dois «⋯» lado a lado, ~60 px que cortavam três rótulos a 320 px.
    expect(
      gatilhos.map((b) => b.getAttribute("data-testid")),
      "voltou um segundo gatilho na linha do celular: a faixa perde a largura que os rótulos pedem",
    ).toEqual(["menu-de-situacao"]);
    const unico = screen.getByTestId("menu-de-situacao");
    expect(unico).toHaveAccessibleName("Situação e abas");
    // Só no celular: no computador o menu do #3313 segue onde estava.
    expect(unico.className.split(/\s+/)).toContain("md:hidden");
    expect(screen.getByTestId("menu-das-abas").className.split(/\s+/)).toContain("max-md:hidden");
  });

  it("o menu único leva ao histórico E à personalização das abas", async () => {
    const user = userEvent.setup({ delay: null });
    const onChange = vi.fn();
    comQuery(<InboxFilters value={VALUE} onChange={onChange} />);

    await user.click(screen.getByTestId("menu-de-situacao"));
    const itens = screen.getAllByRole("menuitemradio").map((el) => el.textContent?.match(/^[^\d]+/)?.[0]);
    expect(itens).toEqual(["Fechadas", "Arquivadas", "Pessoal"]);
    // A porta do #3313 não pode sumir do celular junto com o gatilho dela.
    expect(screen.getByRole("menuitem", { name: "Personalizar abas…" })).toBeInTheDocument();

    await user.click(screen.getByRole("menuitemradio", { name: /Arquivadas/ }));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ tab: "archived" }));

    await user.click(screen.getByTestId("menu-de-situacao"));
    await user.click(screen.getByRole("menuitem", { name: "Personalizar abas…" }));
    expect(screen.getByRole("dialog", { name: "Personalizar abas" })).toBeInTheDocument();
  });
});

describe("gaveta de filtros (#5465)", () => {
  it("nasce fechada: fora da árvore, e o gatilho diz que está fechado", () => {
    comQuery(<InboxFilters value={VALUE} onChange={() => {}} filas={FILAS} />);
    const gatilho = screen.getByTestId("abrir-filtros");
    expect(gatilho.getAttribute("aria-expanded")).toBe("false");
    expect(gatilho.getAttribute("aria-haspopup")).toBe("dialog");
    // Fechada, a gaveta não ocupa linha nenhuma entre a busca e as abas.
    expect(screen.queryByTestId("gaveta-de-filtros"), "a gaveta nasce ABERTA: o topo volta a gastar as linhas de filtro").toBeNull();
  });

  it("abrir traz os filtros num diálogo com nome — inclusive os chips que saíram da busca", async () => {
    const user = userEvent.setup({ delay: null });
    comQuery(<InboxFilters value={VALUE} onChange={() => {}} filas={FILAS} />);
    const gatilho = screen.getByTestId("abrir-filtros");
    await user.click(gatilho);

    expect(gatilho.getAttribute("aria-expanded")).toBe("true");
    const gaveta = screen.getByRole("dialog", { name: "Filtros" });
    expect(gaveta).toBe(screen.getByTestId("gaveta-de-filtros"));
    // O gatilho aponta para a gaveta que abriu: é o par que o leitor de tela segue.
    expect(gatilho.getAttribute("aria-controls")).toBe(gaveta.id);
    // Os controles continuam sendo os mesmos, agora dentro da gaveta.
    expect(within(gaveta).getByLabelText("Filtrar por número de WhatsApp")).toBeInTheDocument();
    expect(within(gaveta).getByTestId("filtro-de-fila")).toBeInTheDocument();
    // "Não lidos" e "Grupos" moram aqui no celular: é o que tira a segunda
    // fileira de chips de cima da lista.
    const naoLidos = within(gaveta).getByRole("button", { name: "Não lidos" });
    expect(naoLidos.getAttribute("aria-pressed")).toBe("false");
  });

  it("Esc fecha a gaveta e devolve o foco ao botão «Filtros»", async () => {
    const user = userEvent.setup({ delay: null });
    comQuery(<InboxFilters value={VALUE} onChange={() => {}} filas={FILAS} />);
    const gatilho = screen.getByTestId("abrir-filtros");
    await user.click(gatilho);
    expect(screen.getByTestId("gaveta-de-filtros")).toBeInTheDocument();

    await user.keyboard("{Escape}");
    // Medido no celular com a gaveta feita à mão: Esc não fazia nada.
    expect(screen.queryByTestId("gaveta-de-filtros"), "Esc não fecha a gaveta de filtros").toBeNull();
    expect(gatilho.getAttribute("aria-expanded")).toBe("false");
    // O Radix devolve o foco num `setTimeout(0)` ao desmontar o diálogo.
    await waitFor(() => expect(document.activeElement).toBe(gatilho));
  });

  it("o foco fica preso na gaveta aberta — o Tab não sai para a lista", async () => {
    const user = userEvent.setup({ delay: null });
    comQuery(<InboxFilters value={VALUE} onChange={() => {}} filas={FILAS} />);
    await user.click(screen.getByTestId("abrir-filtros"));
    const gaveta = screen.getByTestId("gaveta-de-filtros");
    expect(gaveta.contains(document.activeElement)).toBe(true);

    // Medido no celular: no 7º Tab o foco saía para as abas e a lista. Doze
    // Tabs passam do último controle e dão a volta.
    const fora: string[] = [];
    for (let i = 0; i < 12; i++) {
      await user.tab();
      if (!gaveta.contains(document.activeElement)) fora.push(`Tab ${i + 1}: ${document.activeElement?.outerHTML.slice(0, 60)}`);
    }
    expect(fora, "o foco escapou da gaveta de filtros").toEqual([]);
  });

  it("o X fecha a gaveta e devolve o estado de repouso", async () => {
    const user = userEvent.setup({ delay: null });
    comQuery(<InboxFilters value={VALUE} onChange={() => {}} filas={FILAS} />);
    await user.click(screen.getByTestId("abrir-filtros"));
    await user.click(within(screen.getByTestId("gaveta-de-filtros")).getByRole("button", { name: "Fechar" }));
    expect(screen.queryByTestId("gaveta-de-filtros")).toBeNull();
    expect(screen.getByTestId("abrir-filtros").getAttribute("aria-expanded")).toBe("false");
  });

  it("o botão mostra QUANTOS filtros estão ligados — a porta não é cega", () => {
    comQuery(
      <InboxFilters
        value={{ ...VALUE, onlyUnread: true, onlyGroups: true, sector_id: "fila-1" }}
        onChange={() => {}}
        filas={FILAS}
      />,
    );
    const gatilho = screen.getByTestId("abrir-filtros");
    expect(gatilho.textContent).toContain("3");
    // Ligado, o botão se pinta: com filtro escondido e lista curta, sem isto o
    // operador conclui que a lista está quebrada.
    expect(gatilho.className).toContain("bg-accent");
  });

  it("a busca continua no topo, fora da gaveta", async () => {
    const user = userEvent.setup({ delay: null });
    comQuery(<InboxFilters value={VALUE} onChange={() => {}} />);
    const busca = screen.getByLabelText("Buscar conversas");
    await user.click(screen.getByTestId("abrir-filtros"));
    const gaveta = screen.getByTestId("gaveta-de-filtros");
    expect(gaveta.contains(busca)).toBe(false);
  });
});

describe("o botão de iniciar conversa vira flutuante (#5465)", () => {
  it("a faixa larga some no celular e o comando fica no botão 'Nova conversa'", () => {
    comQuery(<BotaoIniciarConversa />);
    const faixa = screen.getByRole("button", { name: "Iniciar conversa" });
    // Auditoria de design (G1): no computador o comando é um ÍCONE na linha da
    // busca, sem faixa própria; no celular o próprio botão some (`max-md:hidden`).
    expect(faixa.className, "o botão do computador apareceu no celular").toContain("max-md:hidden");

    const fab = screen.getByTestId("nova-conversa-no-celular");
    expect(fab.className.split(/\s+/)).toContain("fixed");
    expect(fab.className.split(/\s+/)).toContain("md:hidden");
    expect(fab.textContent).toContain("Nova conversa");
  });
});

describe("as réguas puras da #5465", () => {
  it("abasDoCelular separa trabalho de histórico SEM reordenar", () => {
    expect(abasDoCelular(["ai", "unassigned", "mine", "all", "closed", "archived", "pessoal"])).toEqual({
      linha: ["ai", "unassigned", "mine", "all"],
      gaveta: ["closed", "archived", "pessoal"],
    });
    // Faixa personalizada (#3313): a ordem de quem escolheu manda.
    expect(abasDoCelular(["mine", "all", "archived", "ai"])).toEqual({
      linha: ["mine", "all", "ai"],
      gaveta: ["archived"],
    });
    // Instalação em que quase tudo foi ocultado nunca fica com linha vazia.
    expect(abasDoCelular(["closed", "pessoal"]).linha).toEqual(["closed", "pessoal"]);
  });

  it("contarFiltrosAtivos conta o que a gaveta esconde — e não a busca nem a aba", () => {
    expect(contarFiltrosAtivos({ tab: "ai", search: "ana", onlyUnread: false })).toBe(0);
    expect(contarFiltrosAtivos({ ...VALUE, onlyUnread: true })).toBe(1);
    expect(contarFiltrosAtivos({ ...VALUE, onlyGroups: true, channel_session_id: "c1" })).toBe(2);
    expect(
      contarFiltrosAtivos({
        ...VALUE,
        tag: ["vip", "obra"],
        tagMode: "e",
        assigned_to: "user-2",
        sector_id: "fila-1",
      }),
    ).toBe(3);
  });
});
