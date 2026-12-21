/**
 * A NOVA CAMPANHA NÃO DIVERGE NA HIDRATAÇÃO.
 *
 * Medido na bancada de produção: `/app/campaigns/new` dava `Minified React
 * error #418` em ~10% das cargas. A lista de números vem de
 * `useChannelSessions` (react-query), que o SSR nunca tem e que o shell
 * (`ConnectionHealthDot`) já busca antes de a página hidratar. Quando a
 * resposta chegava primeiro, as `<option>` do "Enviar pelo número" nasciam no
 * render da hidratação, comparado com um HTML que só tinha "Escolha um número".
 * É o #6697 (seletor de número do Inbox) por outra tela.
 *
 * Componente de produção, consultas dublês, `renderToString` e `hydrateRoot` de
 * verdade — o mesmo molde de `hidratacao-do-seletor-de-numero.test.tsx`.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Os números que "chegam" do servidor de dados. `undefined` = ainda não chegaram. */
let canais: Array<{ id: string; display_name: string }> | undefined;

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));
vi.mock("@/hooks/channels/useChannelSessions", () => ({
  useChannelSessions: () => ({ data: canais, isLoading: canais === undefined }),
  channelLabel: (c: { display_name: string }) => c.display_name,
}));
vi.mock("@/hooks/campanhas/useCampanhas", () => ({
  useCriarCampanha: () => ({ mutateAsync: vi.fn(), isPending: false }),
  usePreviaDaAudiencia: () => ({ isPending: false, mutate: vi.fn(), data: undefined }),
  useModelosDaCampanha: () => ({ data: undefined, isLoading: false }),
}));
vi.mock("@/hooks/campanhas/useDestinoDaCampanha", () => ({
  useFunis: () => ({ data: undefined, isLoading: true }),
  useEtapas: () => ({ data: undefined, isLoading: false }),
  useAgentesPublicados: () => ({ data: undefined, isLoading: true }),
}));
vi.mock("@/components/contacts/ImportContactsDialog", () => ({
  ImportContactsDialog: () => null,
}));

import { NovaCampanha as Tela } from "@/app/app/campaigns/new/_client";

/** As etiquetas do público (#6555) consultam por react-query: a tela precisa do provider, como no app. */
function NovaCampanha() {
  return (
    <QueryClientProvider client={new QueryClient()}>
      <Tela />
    </QueryClientProvider>
  );
}

const UM_NUMERO = [{ id: "c1", display_name: "Loja Centro" }];

beforeEach(() => {
  canais = undefined;
});
afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("Nova campanha › o seletor de número hidrata sem divergir da lista de números", () => {
  it("controle: o HTML do servidor sai SEM as opções de número (não há números no servidor)", () => {
    const html = renderToString(<NovaCampanha />);
    expect(html).toContain("Escolha um número");
    expect(html).not.toContain("Loja Centro");
  });

  it("os números chegam ANTES da hidratação: nenhum erro recuperável, e a opção aparece depois", async () => {
    const html = renderToString(<NovaCampanha />);
    // A consulta do shell resolve entre o HTML e a hidratação da página — a janela do #418.
    canais = UM_NUMERO;

    const erros: unknown[] = [];
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const container = document.createElement("div");
    container.innerHTML = html;
    document.body.appendChild(container);

    await act(async () => {
      hydrateRoot(container, <NovaCampanha />, {
        onRecoverableError: (erro) => erros.push(erro),
      });
    });

    expect(erros, "o React teve de recuperar a árvore: o seletor divergiu do HTML").toEqual([]);
    expect(consoleError.mock.calls.filter((c) => /hydrat/i.test(String(c[0])))).toEqual([]);

    // E o número NÃO sumiu para sempre: depois de montar, a opção está lá.
    const select = container.querySelector<HTMLSelectElement>("select#canal");
    expect([...(select?.options ?? [])].map((o) => o.textContent)).toEqual([
      "Escolha um número",
      "Loja Centro",
    ]);
  });

  it("nenhum número conectado: o aviso também só nasce depois de montar", async () => {
    const html = renderToString(<NovaCampanha />);
    canais = [];

    const erros: unknown[] = [];
    vi.spyOn(console, "error").mockImplementation(() => {});
    const container = document.createElement("div");
    container.innerHTML = html;
    document.body.appendChild(container);

    await act(async () => {
      hydrateRoot(container, <NovaCampanha />, {
        onRecoverableError: (erro) => erros.push(erro),
      });
    });

    expect(erros, "o aviso de nenhum número divergiu do HTML").toEqual([]);
    expect(container.textContent).toContain("Nenhum número conectado");
  });
});
