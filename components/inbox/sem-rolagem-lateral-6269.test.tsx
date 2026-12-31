/**
 * SEM ROLAGEM LATERAL NO CELULAR (#6269).
 *
 * O diálogo "Nova conversa" e a gaveta "Ficha do contato" são os dois alvos
 * medidos na issue: em 390 px o `scrollWidth` passava do `clientWidth` e o dedo
 * arrastava o conteúdo para os lados. O jsdom não calcula layout, mas prende o
 * CONTRATO de classes que faz o Chromium/Safari não estourar:
 *
 * 1. `DialogContent` é `grid` com `grid-cols-[minmax(0,1fr)]` (a coluna
 *    implícita `auto` cresce até o `min-content` do filho largo), além de
 *    `overflow-x-hidden` e `[touch-action:pan-y_pinch-zoom]` (rolagem vertical
 *    e zoom de pinça; sem `pinch-zoom` a pinça no diálogo não amplia a tela).
 *    Vale para TODOS os diálogos, por isso o caso abaixo monta mais de um.
 * 2. `SheetContent` lateral não aceita arrasto horizontal.
 * 3. A lista de sugeridos trunca o telefone e o seletor de modelo cabe na
 *    largura disponível (sem `w-auto` solto no celular).
 * 4. O cartão da carteira no modo compacto quebra linha em vez de empurrar
 *    "Salvar carteira" para fora, e o `<select>` usa `text-base` no celular
 *    para não disparar o zoom automático do iOS.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Sheet, SheetContent } from "@/components/ui/sheet";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({ user: { id: "u-eu" } }),
  usePermission: () => true,
}));
vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));
vi.mock("@/lib/api/client", () => ({
  apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn() },
}));
vi.mock("@/components/channels/SeletorDeCanalParaConversa", () => ({
  useConversaNovaComEscolhaDeCanal: () => ({
    iniciarConversa: vi.fn(),
    abrindo: false,
    seletor: null,
  }),
}));
vi.mock("@/hooks/contacts/useContactList", () => ({
  useContactList: () => ({
    isFetching: false,
    data: {
      pages: [
        {
          data: [
            {
              id: "c1",
              name: "Maria Aparecida dos Santos",
              display_name: null,
              address_book_name: null,
              phone_number: "+5511999990001",
              email: null,
              is_anonymized: false,
              created_at: "2026-01-01T00:00:00.000Z",
            },
            {
              id: "c2",
              name: "João Pedro Pereira",
              display_name: null,
              address_book_name: null,
              phone_number: "+5511988880002",
              email: null,
              is_anonymized: false,
              created_at: "2026-01-01T00:00:00.000Z",
            },
          ],
        },
      ],
    },
  }),
}));
vi.mock("@/hooks/inbox/useMessageTemplates", () => ({
  useMessageTemplates: () => ({
    data: [
      {
        id: "m1",
        title: "Boas-vindas com um título bem comprido para testar a largura",
        body: "Oi!",
        shortcut: null,
        owner_user_id: null,
      },
    ],
  }),
}));
vi.mock("@/hooks/contacts/useCarteiraDoContato", () => ({
  useCarteiraDoContato: () => ({
    isLoading: false,
    isError: false,
    data: { contact_id: "c1", dono_user_id: "u-a", qualificado: true, pode_alterar: true },
  }),
  useDefinirCarteira: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/inbox/useAssignableMembers", () => ({
  useAssignableMembers: () => ({
    isLoading: false,
    data: [{ user_id: "u-a", role: "agent", full_name: "Ana Vendas" }],
  }),
}));

import { IniciarConversaDialog } from "./PainelIniciarConversa";
import { CartaoDaCarteira } from "@/components/contacts/CartaoDaCarteira";

function classes(el: Element): string[] {
  return (el.getAttribute("class") ?? "").split(/\s+/).filter(Boolean);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("nenhuma rolagem lateral no celular (#6269)", () => {
  it("DialogContent compartilhado trava largura e arrasto horizontal", () => {
    render(
      <>
        <Dialog open>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Primeiro diálogo</DialogTitle>
            </DialogHeader>
            <p>conteúdo</p>
          </DialogContent>
        </Dialog>
        <Dialog open>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Segundo diálogo</DialogTitle>
            </DialogHeader>
            <p>conteúdo</p>
          </DialogContent>
        </Dialog>
      </>,
    );

    // Dois `Dialog` abertos de uma vez: com o focus trap do Radix o primeiro
    // ganha `aria-hidden`, então a consulta é pelo papel no DOM, não por
    // `getAllByRole` (que esconderia um deles).
    const dialogos = Array.from(document.querySelectorAll('[role="dialog"]'));
    expect(dialogos).toHaveLength(2);
    for (const dialogo of dialogos) {
      const cls = classes(dialogo);
      expect(cls).toContain("grid-cols-[minmax(0,1fr)]");
      expect(cls).toContain("overflow-x-hidden");
      expect(cls).toContain("overflow-y-auto");
      expect(cls).toContain("[touch-action:pan-y_pinch-zoom]");
      expect(cls).toContain("[&>*]:min-w-0");
    }
  });

  it("SheetContent lateral trava o eixo X nos dois lados", () => {
    for (const side of ["left", "right"] as const) {
      const { unmount } = render(
        <Sheet open>
          <SheetContent side={side}>
            <p>conteúdo da gaveta</p>
          </SheetContent>
        </Sheet>,
      );
      const gaveta = screen.getByRole("dialog");
      const cls = classes(gaveta);
      expect(cls, `lado ${side}`).toContain("overflow-x-hidden");
      expect(cls, `lado ${side}`).toContain("overscroll-x-none");
      expect(cls, `lado ${side}`).toContain("[touch-action:pan-y_pinch-zoom]");
      unmount();
    }
  });

  it("'Nova conversa': linhas de contato truncam o telefone e o seletor de modelo cabe", () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <IniciarConversaDialog open onOpenChange={() => {}} />
      </QueryClientProvider>,
    );

    const dialogo = screen.getByRole("dialog");
    expect(classes(dialogo)).toContain("grid-cols-[minmax(0,1fr)]");

    const lista = dialogo.querySelector(".max-h-40");
    if (!lista) throw new Error("a lista de contatos sugeridos não apareceu");
    const clsLista = classes(lista);
    expect(clsLista).toContain("min-w-0");
    expect(clsLista).toContain("overflow-x-hidden");

    const telefone = Array.from(lista.querySelectorAll("span")).find((span) =>
      classes(span).includes("text-xs"),
    );
    if (!telefone) throw new Error("o telefone da linha de contato não apareceu");
    const clsTelefone = classes(telefone);
    expect(clsTelefone).toContain("max-w-[45%]");
    expect(clsTelefone).toContain("truncate");

    const gatilho = screen.getByRole("combobox", { name: "Usar modelo de mensagem" });
    const clsGatilho = classes(gatilho);
    expect(clsGatilho).toContain("w-full");
    expect(clsGatilho).toContain("max-w-full");
    expect(clsGatilho).toContain("sm:w-auto");
    expect(clsGatilho).not.toContain("w-auto");
  });

  it("carteira compacta quebra linha e o select não força text-xs no celular", () => {
    render(<CartaoDaCarteira contactId="c1" compacto />);

    const seletor = screen.getByTestId("carteira-seletor");
    const linha = seletor.parentElement?.parentElement;
    if (!linha) throw new Error("a linha do seletor da carteira não apareceu");
    expect(classes(linha)).toContain("flex-wrap");

    const clsSeletor = classes(seletor);
    expect(clsSeletor).toContain("text-base");
    expect(clsSeletor).toContain("lg:text-xs");
    expect(clsSeletor).not.toContain("text-xs");

    const salvar = screen.getByTestId("carteira-salvar");
    expect(classes(salvar)).toContain("h-11");
  });

  it("carteira compacta: a partir de lg (Ficha em coluna) select e 'Salvar carteira' na MESMA linha", () => {
    // A 1280 a coluna tem ~223 px úteis: `min-w-[10rem]` + gap-2 + botão px-3
    // passava disso e o `flex-wrap` jogava o botão para baixo. A quebra é só do
    // celular; em `lg` a linha volta a ser a da main (nowrap, gap-1, min-w-0).
    render(<CartaoDaCarteira contactId="c1" compacto />);

    const seletor = screen.getByTestId("carteira-seletor");
    const coluna = seletor.parentElement;
    const linha = coluna?.parentElement;
    if (!coluna || !linha) throw new Error("a linha do seletor da carteira não apareceu");
    expect(classes(linha)).toContain("lg:flex-nowrap");
    expect(classes(linha)).toContain("lg:gap-1");
    expect(classes(coluna)).toContain("lg:min-w-0");
    expect(classes(seletor)).toContain("lg:px-1.5");
    expect(classes(screen.getByTestId("carteira-salvar"))).toContain("lg:px-2");
  });
});
