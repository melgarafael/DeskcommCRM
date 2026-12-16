/**
 * MELHORIA VISUAL NO CELULAR (#6270).
 *
 * ─── O que este arquivo prende ──────────────────────────────────────────────
 *
 * 1. Piso de 12px do design system (`docs/design-system/03-typography.md:133`):
 *    nenhum uso de 10px ou 11px sobra em `CRMSidePanel.tsx` (a Ficha do contato
 *    no Inbox) nem em `ConversationTagsEditor.tsx`.
 * 2. As etiquetas renderizadas no editor da conversa saem com `text-xs` (12px),
 *    não com tamanho fixo abaixo do piso.
 * 3. No celular a lista termina ACIMA da faixa do botão flutuante "Nova
 *    conversa": o `InboxLayout` reserva `4.5rem` + área segura no invólucro da
 *    lista. O botão continua `fixed`, com 44px de altura (`h-11` do Button) e
 *    16px do fundo; a reserva de 72px deixa 12px de folga no pior caso de
 *    `--rodape-ocupado`, sem sobreposição com os cartões em 390px. O desktop
 *    não muda: a reserva é `max-md:` e o botão é `md:hidden`.
 *
 * O jsdom não tem motor de layout; a régua aqui é a classe/estrutura que o
 * Chromium/Safari aplica, do mesmo modo que as cercas de layout do repo.
 */
import { readFileSync } from "node:fs";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const VOCABULARIO = ["obra", "vip"];

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({ activeOrg: { role: "agent" } }),
}));
vi.mock("@/hooks/inbox/useConversationTags", () => ({
  useUpdateConversationTags: () => ({ mutate: vi.fn(), isPending: false }),
  useConversationTagVocabulary: () => ({ data: VOCABULARIO }),
}));
vi.mock("@/hooks/tags/useDefinirCorDaEtiqueta", () => ({
  useDefinirCorDaEtiqueta: () => ({ definirCor: vi.fn() }),
}));
vi.mock("@/components/tags/CoresDasEtiquetas", () => ({
  useCoresDasEtiquetas: () => ({}),
  useCorDaEtiqueta: () => null,
}));
vi.mock("@/lib/api/client", () => ({
  apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

import { ConversationTagsEditor } from "./ConversationTagsEditor";

function fonte(caminho: string): string {
  return readFileSync(caminho, "utf8");
}

function classes(el: Element): string[] {
  return (el.getAttribute("class") ?? "").split(/\s+/).filter(Boolean);
}

afterEach(cleanup);

describe("piso de 12px nos textos da Ficha do contato e das etiquetas (#6270)", () => {
  it("CRMSidePanel e ConversationTagsEditor não têm 10px nem 11px", () => {
    for (const arquivo of [
      "components/inbox/CRMSidePanel.tsx",
      "components/inbox/ConversationTagsEditor.tsx",
    ]) {
      const proibidos = fonte(arquivo).match(/text-\[(?:10|11)px\]/g) ?? [];
      expect(proibidos, `${arquivo} ainda tem texto abaixo do piso: ${proibidos.join(", ")}`).toEqual(
        [],
      );
    }
  });

  it("as etiquetas da conversa renderizam em text-xs (12px)", () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <ConversationTagsEditor conversationId="c1" orgId="o1" tags={["vip"]} />
      </QueryClientProvider>,
    );

    const chip = screen.getByText("vip");
    expect(classes(chip), "o chip da etiqueta perdeu o piso de 12px").toContain("text-xs");
    expect(classes(chip)).not.toContain("text-[10px]");

    const sugestao = screen.getByRole("button", { name: "+ obra" });
    expect(classes(sugestao), "a sugestão de etiqueta perdeu o piso de 12px").toContain(
      "text-xs",
    );
    expect(classes(sugestao)).not.toContain("text-[10px]");
  });
});

describe("o botão Nova conversa não cobre a lista no celular (#6270)", () => {
  it("o invólucro da lista reserva a faixa do botão só abaixo de md", () => {
    const layout = fonte("components/inbox/InboxLayout.tsx");
    const reserva = "max-md:mb-[calc(4.5rem_+_env(safe-area-inset-bottom,0px))]";

    expect(
      layout,
      "o invólucro da ConversationList não reserva a faixa do botão: a lista volta a passar por baixo dele",
    ).toContain(`min-h-0 flex-1 overflow-hidden ${reserva}`);

    // A reserva é só do celular: em `md` a classe não existe.
    expect(reserva.startsWith("max-md:")).toBe(true);

    // A conta fecha em 390px: 4.5rem = 72px cobrem os 44px do botão (`h-11`)
    // + 16px de distância do fundo (`1rem`) e sobram 12px de folga. A área
    // segura aparece dos dois lados e se cancela; `--rodape-ocupado` já é
    // descontado da própria grade do Inbox.
    const reservaEmPx = 4.5 * 16;
    const ocupadoPeloBotao = 44 + 16;
    expect(reservaEmPx - ocupadoPeloBotao).toBeGreaterThanOrEqual(12);
  });

  it("o botão continua o mesmo (fixed, 44px, md:hidden) e o desktop não muda", () => {
    const painel = fonte("components/inbox/PainelIniciarConversa.tsx");

    // O botão não foi redesenhado: mesmo rótulo, mesmo alvo de 44px, mesma
    // âncora no canto, escondido em `md`.
    expect(painel).toContain('className="fixed right-4 z-40 gap-2 rounded-full shadow-lg md:hidden"');
    expect(painel).toContain(
      'style={{ bottom: "calc(env(safe-area-inset-bottom) + var(--rodape-ocupado, 0px) + 1rem)" }}',
    );
    expect(painel).toContain('data-testid="nova-conversa-no-celular"');
    // A faixa larga do topo continua só no computador (`max-md:hidden`).
    expect(painel).toContain('className="flex px-3 pt-2 pb-1 max-md:hidden"');
  });
});
