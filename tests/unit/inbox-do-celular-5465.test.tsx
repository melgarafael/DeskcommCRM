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
 * em UMA linha (colunas iguais, nada de rolagem horizontal — a rolagem já foi
 * tentada no #2745 e escondia "Arquivadas"), o histórico num seletor de
 * situação, e os filtros numa gaveta inferior.
 *
 * ─── O que este teste prova, e o que NÃO prova ─────────────────────────────
 *
 * O jsdom não tem motor de layout: medir "metade da tela" aqui devolveria zero
 * em tudo e passaria por ausência de motor — o pior verde que existe. O que se
 * prende aqui é a ESTRUTURA que produz a altura menor, e ela é textual:
 *
 *   - a faixa é `grid-cols-4` abaixo do `md` (uma linha) e continua
 *     `flex-wrap` acima (a catraca do #2745 segue de pé);
 *   - só quatro abas aparecem na linha; as três de histórico existem na mesma
 *     árvore, escondidas por CSS e alcançáveis pelo menu de situação;
 *   - os filtros nascem FORA do fluxo (`fixed`) e fechados (`max-md:hidden`),
 *     com os mesmos controles de antes dentro da gaveta;
 *   - o contador virou selo (não texto solto).
 *
 * A altura em pixel é assunto de browser real (Playwright); aqui a sabotagem
 * que reprova é voltar o layout: tirar o grid, devolver as sete abas à linha
 * ou fazer os filtros nascerem abertos deixa este arquivo vermelho.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

import {
  InboxFilters,
  abasDoCelular,
  contarFiltrosAtivos,
  type InboxFiltersValue,
} from "@/components/inbox/InboxFilters";
import { BotaoIniciarConversa } from "@/components/inbox/PainelIniciarConversa";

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
  it("abaixo do `md` a faixa é um grid de quatro colunas, sem rolagem", () => {
    comQuery(<InboxFilters value={VALUE} onChange={() => {}} />);
    const classes = faixa().className.split(/\s+/);
    // O que faz a linha ser UMA: quatro colunas iguais. `flex-wrap` sozinho
    // (o desenho até aqui) quebrava sete abas em duas linhas em 390px.
    expect(classes, "a faixa deixou de ser grid no celular: as abas voltam a quebrar em duas linhas").toContain(
      "max-md:grid",
    );
    expect(classes).toContain("max-md:grid-cols-4");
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

  it("as três de histórico têm porta própria na linha: o seletor de situação", () => {
    comQuery(<InboxFilters value={VALUE} onChange={() => {}} />);
    const botao = screen.getByTestId("menu-de-situacao");
    // Só no celular: no computador as três já são abas da faixa.
    expect(botao.className.split(/\s+/)).toContain("md:hidden");
    expect(botao.getAttribute("aria-label")).toBe("Situação");
  });

  it("com uma aba de histórico aberta, o seletor diz onde a pessoa está", () => {
    comQuery(<InboxFilters value={{ ...VALUE, tab: "archived" }} onChange={() => {}} />);
    // `?filter=archived` no telefone: sem isto, a linha de quatro abas aparece
    // sem nenhuma marcada e ninguém sabe de onde veio a lista.
    expect(screen.getByTestId("menu-de-situacao").textContent).toContain("Arquivadas");
  });

  it("o contador é um selo, não número solto ao lado do rótulo", () => {
    comQuery(<InboxFilters value={VALUE} onChange={() => {}} />);
    const aba = screen.getByRole("tab", { name: /Automático/ });
    const contador = within(aba).getByText("12");
    const classes = contador.className.split(/\s+/);
    expect(classes, "o contador voltou a ser texto solto: a aba lê como 'Automático12'").toContain(
      "rounded-full",
    );
    expect(classes).toContain("text-[10px]");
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

describe("gaveta de filtros (#5465)", () => {
  it("nasce fechada, fora do fluxo, e o gatilho diz que está fechado", () => {
    comQuery(<InboxFilters value={VALUE} onChange={() => {}} filas={FILAS} />);
    const gatilho = screen.getByTestId("abrir-filtros");
    expect(gatilho.getAttribute("aria-expanded")).toBe("false");
    expect(gatilho.getAttribute("aria-controls")).toBe("gaveta-de-filtros");

    const gaveta = screen.getByTestId("gaveta-de-filtros");
    const classes = gaveta.className.split(/\s+/);
    // `fixed` é o que devolve a altura: fechada, a gaveta não ocupa linha
    // nenhuma entre a busca e as abas.
    expect(classes, "a gaveta deixou de ser painel fixo: os filtros voltam a empurrar a lista").toContain(
      "max-md:fixed",
    );
    expect(classes, "a gaveta nasce ABERTA: o topo volta a gastar as linhas de filtro").toContain(
      "max-md:hidden",
    );
    // Os controles continuam sendo os mesmos, agora dentro da gaveta.
    expect(within(gaveta).getByLabelText("Filtrar por número de WhatsApp")).toBeInTheDocument();
    expect(within(gaveta).getByTestId("filtro-de-fila")).toBeInTheDocument();
  });

  it("abrir traz os filtros para a gaveta — inclusive os chips que saíram da busca", () => {
    comQuery(<InboxFilters value={VALUE} onChange={() => {}} filas={FILAS} />);
    const gatilho = screen.getByTestId("abrir-filtros");
    fireEvent.click(gatilho);

    expect(gatilho.getAttribute("aria-expanded")).toBe("true");
    const gaveta = screen.getByTestId("gaveta-de-filtros");
    expect(gaveta.className).not.toContain("max-md:hidden");
    expect(gaveta.getAttribute("data-aberta")).toBe("");

    // "Não lidos" e "Grupos" moram aqui no celular: é o que tira a segunda
    // fileira de chips de cima da lista.
    const naoLidos = within(gaveta).getByRole("button", { name: "Não lidos" });
    expect(naoLidos.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(naoLidos);
    expect(within(gaveta).getByRole("button", { name: "Não lidos" })).toBeInTheDocument();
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

  it("o X fecha a gaveta e devolve o estado de repouso", () => {
    comQuery(<InboxFilters value={VALUE} onChange={() => {}} filas={FILAS} />);
    fireEvent.click(screen.getByTestId("abrir-filtros"));
    fireEvent.click(screen.getByRole("button", { name: "Fechar filtros" }));
    expect(screen.getByTestId("gaveta-de-filtros").className).toContain("max-md:hidden");
    expect(screen.getByTestId("abrir-filtros").getAttribute("aria-expanded")).toBe("false");
  });

  it("a busca continua no topo, fora da gaveta", () => {
    comQuery(<InboxFilters value={VALUE} onChange={() => {}} />);
    const busca = screen.getByLabelText("Buscar conversas");
    const gaveta = screen.getByTestId("gaveta-de-filtros");
    expect(gaveta.contains(busca)).toBe(false);
  });
});

describe("o botão de iniciar conversa vira flutuante (#5465)", () => {
  it("a faixa larga some no celular e o comando fica no botão 'Nova conversa'", () => {
    comQuery(<BotaoIniciarConversa />);
    const faixa = screen.getByRole("button", { name: "Iniciar conversa" });
    expect(faixa.closest("div")?.className, "a faixa do topo não recolheu: são 52px antes da lista").toContain(
      "max-md:hidden",
    );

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
