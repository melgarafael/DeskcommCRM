/**
 * INBOX, TOQUE E FILTROS — o recorte do #6667 (auditoria de design, G1 e G2).
 *
 * ─── O que estava medido na tela ─────────────────────────────────────────────
 * Numa instalação atualizada, comparando o MESMO Inbox em computador (coluna de
 * 272 px) e celular (390 px):
 *
 *   ┌──────────────────────────────┬──────────┬──────────┐
 *   │ faixa                        │ PC (px)  │ celular  │
 *   ├──────────────────────────────┼──────────┼──────────┤
 *   │ "Iniciar conversa"           │   44     │    0     │
 *   │ busca                        │   36     │   36     │
 *   │ chips "Não lidos"/"Grupos"   │   36+8   │    0     │
 *   │ seletores (até 2 linhas)     │   72+8   │    0     │
 *   │ abas (2 linhas no PC)        │   68     │   30     │
 *   │ "Ordem:"                     │   44     │   44     │
 *   ├──────────────────────────────┼──────────┼──────────┤
 *   │ topo antes da lista          │  ~344    │  ~134    │
 *   └──────────────────────────────┴──────────┴──────────┘
 *
 * O celular já era compacto porque a compactação dele estava presa a `max-md:`
 * — e a coluna da lista tem 272–300 px nos DOIS. Este recorte aplica a mesma
 * régua onde a coluna é estreita de fato:
 *
 *   G1 — «Iniciar conversa» deixa a faixa própria e vira ícone na linha da
 *        busca (`acaoDaBusca`), com o mesmo nome acessível.
 *   G2 — chips e seletores passam a uma fila única, com rolagem interna, e a
 *        linha "Ordem:" vira ícone com rótulo só do ativo.
 *   Toque — 44 px nas setas das abas, no gatilho do menu do celular e nas
 *        caixas de seleção em lote; celular deitado ganha teto de 45 % no
 *        cabeçalho.
 *
 * ─── O que o jsdom prova, e o que não prova ─────────────────────────────────
 * Prova a ESTRUTURA que produz a altura menor (classes, hierarquia, quem fica
 * dentro de quem) e o que o leitor de tela ouve. Não mede pixel: a contagem de
 * "6–7 conversas na tela" é prova de browser real (`getBoundingClientRect`).
 * Onde a asserção é sobre a forma da árvore (o wrapper do cabeçalho e a linha
 * "Ordem:"), lê-se o fonte — o mesmo recurso de `composer-mic-em-canal-sem-voz`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";

import { AssistenteFlutuante } from "@/components/assistente-gerencial/AssistenteFlutuante";
import { VagaDoAssistente } from "@/components/assistente-gerencial/VagaDoAssistente";
import { apiClient } from "@/lib/api/client";
import { ProvedorDaOcupacaoDoRodape } from "@/lib/ui/rodape-ocupado";
import { InboxFilters, type InboxFiltersValue } from "@/components/inbox/InboxFilters";

vi.mock("@/hooks/inbox/useMinhasNaoLidas", () => ({
  useMinhasNaoLidas: () => ({ data: 0 }),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => window.location.pathname,
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
vi.mock("@/lib/api/client", () => ({ apiClient: { post: vi.fn() } }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/channels/useChannelSessions", () => ({
  useChannelSessions: () => ({ data: [] }),
  channelLabel: () => "",
}));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({
    activeOrg: { orgId: "org-1", role: "admin", visibility_mode: "all" },
  }),
}));
vi.mock("@/hooks/inbox/useConversationTags", () => ({
  useConversationTagVocabulary: () => ({ data: [] }),
}));
vi.mock("@/hooks/contacts/useContactTagVocabulary", () => ({
  useContactTagVocabulary: () => ({ data: [] }),
}));
vi.mock("@/hooks/inbox/useConversationCounts", () => ({
  useConversationCounts: () => ({ data: undefined }),
}));

const VALUE: InboxFiltersValue = { tab: "all", search: "", onlyUnread: false };
const FILAS = [{ id: "fila-1", name: "Plantão", color: "#2e7d32" }] as never;

const fonte = (caminho: string) => readFileSync(join(process.cwd(), caminho), "utf8");

function classes(el: Element): string[] {
  return el.className.split(/\s+/).filter(Boolean);
}

afterEach(cleanup);

describe("G2 — uma fila só de filtros no computador", () => {
  it("chips e seletores moram na MESMA fila, escondida no celular", () => {
    render(<InboxFilters value={VALUE} onChange={() => {}} filas={FILAS} />);

    const fila = screen.getByTestId("fila-de-filtros");
    const naoLidos = screen.getByRole("button", { name: "Não lidos" });
    const grupos = screen.getByRole("button", { name: "Grupos" });
    const seletorDeFila = screen.getByLabelText("Filtrar por fila");

    // Os quatro controles na fila: nada empilha em três faixas.
    expect(fila.contains(naoLidos)).toBe(true);
    expect(fila.contains(grupos)).toBe(true);
    expect(fila.contains(seletorDeFila)).toBe(true);

    // Uma linha só, que rola por dentro e não aparece no celular (lá a ganha
    // a gaveta do #5465).
    expect(classes(fila)).toContain("flex-nowrap");
    expect(classes(fila)).toContain("overflow-x-auto");
    expect(classes(fila)).toContain("hidden");
    expect(classes(fila)).toContain("md:flex");
    // A busca não entra na fila.
    expect(fila.contains(screen.getByLabelText("Buscar conversas"))).toBe(false);
  });

  it("no computador os chips encolhem para a altura dos seletores", () => {
    render(<InboxFilters value={VALUE} onChange={() => {}} filas={FILAS} />);
    expect(classes(screen.getByRole("button", { name: "Não lidos" }))).toContain("md:pointer-fine:h-8");
    expect(classes(screen.getByRole("button", { name: "Grupos" }))).toContain("md:pointer-fine:h-8");
  });
});

describe("G1 — «Iniciar conversa» na linha da busca", () => {
  it("a ação entra na linha, ao lado do campo e antes do «Filtros»", () => {
    render(
      <InboxFilters
        value={VALUE}
        onChange={() => {}}
        acaoDaBusca={<button type="button" data-testid="iniciar-conversa-no-computador">+</button>}
      />,
    );
    const campo = screen.getByLabelText("Buscar conversas");
    const linha = campo.parentElement!.parentElement!;
    const acao = screen.getByTestId("iniciar-conversa-no-computador");
    expect(acao.parentElement).toBe(linha);
    expect(linha.contains(acao)).toBe(true);
  });

  it("o layout monta o botão como `acaoDaBusca` e não como faixa própria", () => {
    const layout = fonte("components/inbox/InboxLayout.tsx");
    expect(layout).toContain("acaoDaBusca={<BotaoIniciarConversa />}");
    // A linha solta acima da busca era a faixa de 44 px — agora o componente só
    // existe DENTRO de `acaoDaBusca`.
    expect(layout, "a faixa própria de «Iniciar conversa» voltou para o topo da lista").not.toMatch(
      /\n\s*<BotaoIniciarConversa\s*\/>\n/,
    );
  });

  it("o botão do computador é ícone, mantém o nome acessível e sai do celular", () => {
    const painel = fonte("components/inbox/PainelIniciarConversa.tsx");
    expect(painel).toContain('data-testid="iniciar-conversa-no-computador"');
    expect(painel).toContain('aria-label={t("Iniciar conversa")}');
    expect(painel).toContain('title={t("Iniciar conversa")}');
    expect(painel).toContain('className="ds-alvo-44 h-9 w-9 shrink-0 max-md:hidden"');
  });
});

describe("G2 — a linha «Ordem:» cabe em 272 px", () => {
  const layout = fonte("components/inbox/InboxLayout.tsx");
  const inicioDoBloco = layout.indexOf('{filterValue.tab === "unassigned" && (');
  const ordem = layout.slice(inicioDoBloco, inicioDoBloco + 4000);

  it("o rótulo «Ordem:» vira só texto para leitor de tela", () => {
    expect(ordem).toContain('<span className="sr-only">{t("Ordem:")}</span>');
    // O texto visível que sobrava na linha era o "mr-1 text-text-muted".
    expect(layout).not.toContain('mr-1 text-text-muted">{t("Ordem:")}');
  });

  it("os dois botões têm ícone, nome acessível e dica", () => {
    expect(ordem).toContain("ClockCounterClockwise");
    expect(ordem).toContain("Hourglass");
    expect(ordem).toContain("aria-label={rotulo}");
    expect(ordem).toContain("title={rotulo}");
  });

  it("a linha usa contêiner: em 272 px só o ativo mostra o texto", () => {
    expect(ordem).toContain("@container flex flex-nowrap");
    expect(ordem).toContain('hidden @[21rem]:inline');
  });
});

describe("Toque — 44 px onde o dedo erra, e celular deitado com teto", () => {
  it("as setas das abas e o gatilho do menu do celular têm a área de 44 px", () => {
    const filtros = fonte("components/inbox/InboxFilters.tsx");
    // Duas setas + o gatilho «Situação e abas».
    expect(filtros.match(/ds-alvo-44 flex/g)?.length ?? 0).toBeGreaterThanOrEqual(3);
  });

  it("as caixas de seleção em lote ganham área de 44 px só quando aparecem", () => {
    const css = fonte("app/globals.css");
    expect(css).toContain(".ds-alvo-44-na-selecao");
    expect(css).toContain("[data-selecionando] .ds-alvo-44-na-selecao::after");
    expect(fonte("components/inbox/ConversationList.tsx")).toContain('className="ds-alvo-44-na-selecao flex h-4 w-4');
    expect(fonte("components/inbox/ConversationListItem.tsx")).toContain('"ds-alvo-44-na-selecao mt-3 ml-2');
  });

  it("no celular deitado o cabeçalho da lista rola dentro de 45 % da altura", () => {
    const layout = fonte("components/inbox/InboxLayout.tsx");
    expect(layout).toContain(
      "[@media(max-height:600px)_and_(pointer:coarse)]:max-h-[45%] [@media(max-height:600px)_and_(pointer:coarse)]:overflow-y-auto",
    );
  });

  it("o modo deitado pede dedo: toda régua de altura curta leva `pointer: coarse`", () => {
    // Só a altura pegava também o notebook com janela baixa (escala de 150 %,
    // zoom): ~600 px úteis, ponteiro fino, e a barra da conversa perdia
    // Transferir/Fechar. Cada `(max-height: 600px)` — no matchMedia e nas
    // variantes do Tailwind — tem de vir junto com `(pointer: coarse)`.
    for (const arquivo of ["components/inbox/ConversationHeader.tsx", "components/inbox/InboxLayout.tsx"]) {
      const src = fonte(arquivo);
      const todas = src.match(/\(max-height: ?600px\)/g) ?? [];
      const comDedo = src.match(/\(max-height: ?600px\)(?: and |_and_)\(pointer: ?coarse\)/g) ?? [];
      expect(todas.length, arquivo).toBeGreaterThan(0);
      expect(comDedo.length, arquivo).toBe(todas.length);
    }
  });
});

describe("#7205 — entrada do Assistente no Inbox", () => {
  const id = "55555555-5555-4555-8555-555555555555";
  const ocupacao = () => document.documentElement.style.getPropertyValue("--rodape-ocupado");

  function montar() {
    const media = Object.assign(new EventTarget(), { matches: true });
    vi.stubGlobal("matchMedia", () => media);
    const tela = (lista: boolean, conversa: boolean) => (
      <ProvedorDaOcupacaoDoRodape>
        {lista && <InboxFilters value={VALUE} onChange={() => {}} />}
        {conversa && (
          <div data-testid="barra-celular">
            <VagaDoAssistente />
          </div>
        )}
        <AssistenteFlutuante organizacao="org-1" usuario="gestor" />
      </ProvedorDaOcupacaoDoRodape>
    );
    const { rerender } = render(tela(true, true));
    return {
      mostrar: (lista: boolean, conversa: boolean) => rerender(tela(lista, conversa)),
      redimensionar: (computador: boolean) => {
        act(() => {
          media.matches = computador;
          media.dispatchEvent(new Event("change"));
        });
      },
    };
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    window.history.replaceState(null, "", "/");
  });

  it("usa a linha da busca sem reservar rodapé e envia a conversa escolhida", async () => {
    window.history.replaceState(null, "", "/app/inbox?id=" + id);
    vi.mocked(apiClient.post).mockResolvedValueOnce({ data: { resposta: "OK", fontes: [] } });
    montar();
    expect(ocupacao()).toBe("0px");
    const linha = screen.getByLabelText("Buscar conversas").parentElement!.parentElement!;
    const entrada = within(linha).getByRole("button", { name: "Perguntar ao Assistente sobre esta conversa" });
    fireEvent.click(entrada);
    const campo = within(screen.getByRole("dialog")).getByRole("textbox");
    fireEvent.change(campo, { target: { value: "Quem atendeu?" } });
    fireEvent.click(screen.getByRole("button", { name: "Enviar" }));
    await screen.findByText("OK");
    expect(vi.mocked(apiClient.post).mock.calls[0]?.[1]).toMatchObject({ conversa_id: id });
    fireEvent.keyDown(campo, { key: "Escape" });
    expect(entrada).toHaveFocus();
  });

  it("troca de vaga ao redimensionar e só volta a reservar ao sair do Inbox no computador", () => {
    window.history.replaceState(null, "", "/app/inbox?id=" + id);
    const { mostrar, redimensionar } = montar();
    const celular = within(screen.getByTestId("barra-celular"));
    expect(celular.queryByRole("button")).toBeNull();
    redimensionar(false);
    expect(celular.getByRole("button")).toBeVisible();
    redimensionar(true);
    expect(celular.queryByRole("button")).toBeNull();
    window.history.replaceState(null, "", "/app/inbox");
    mostrar(true, false);
    expect(screen.getByRole("button", { name: "Assistente do CRM" })).toBeVisible();
    expect(ocupacao()).toBe("0px");
    window.history.replaceState(null, "", "/app/tasks");
    mostrar(false, false);
    expect(screen.getByRole("button", { name: "Abrir Assistente do CRM" })).toBeVisible();
    expect(ocupacao()).toBe("140px");
  });
});
