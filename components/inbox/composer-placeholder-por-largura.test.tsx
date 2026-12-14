/**
 * O RÓTULO DO COMPOSITOR CABE NA LARGURA QUE ELE TEM (#6181).
 *
 * Medido na issue, com o CSS do produto e o Playwright: a 375px o texto
 * «Escreva uma mensagem…» mede 182px (Atkinson 16px, a fonte do `body`) e a área
 * útil do campo, 177px — o `padding` de 12px de cada lado já descontado. O
 * texto quebra em duas linhas dentro de um campo de uma linha só. A 320px é
 * pior; a 390px o campo tem ~192px e o texto completo cabe.
 *
 * O jsdom NÃO faz layout: aqui se prende a REGRA — qual rótulo cada faixa
 * recebe —, não o pixel. Quem mediu o pixel foi o canvas do Chromium com a
 * fonte real, e o que fica para a tela é o conferir do PR. A régua do texto
 * contra a largura útil do campo veio da issue: `scrollHeight <= clientHeight`
 * dá falso positivo no lg+ e não serve.
 *
 * A faixa é a de `(min-width: 390px)`: abaixo dela, rótulo curto; dela para
 * cima, o texto completo. O «Enviar» (#6134) é o mesmo alvo de 44px nas duas —
 * o rótulo curto não pode comprar espaço encolhendo o botão.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

vi.mock("@/hooks/i18n/useT", () => ({
  useT: () => (texto: string) => texto,
}));

vi.mock("@/hooks/inbox/useSendMessage", () => ({
  useSendMessage: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/inbox/useCreateNote", () => ({
  useCreateNote: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/inbox/useUploadMedia", () => ({
  useUploadMedia: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/inbox/useRascunhoAssistido", () => ({
  useRascunhoAssistido: () => ({ sugestao: undefined, invalidar: () => {} }),
}));
vi.mock("@/hooks/inbox/useAssignableMembers", () => ({
  useAssignableMembers: () => ({ data: [] }),
}));
vi.mock("@/hooks/inbox/useMembrosDoGrupo", () => ({
  useMembrosDoGrupo: () => ({ data: undefined, isLoading: false }),
}));
vi.mock("@/hooks/inbox/useMessageTemplates", () => ({
  useMessageTemplates: () => ({ data: [], isLoading: false }),
  useGruposDeRespostas: () => ({ data: [] }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
vi.mock("@/lib/inbox/clipboard-image", () => ({ imagemDoClipboard: vi.fn(() => null) }));
vi.mock("@/lib/notifications/mentions", () => ({
  embutirMencoes: vi.fn((body: string) => body),
  podarMencoesDaEdicao: vi.fn((_antes: string, _depois: string, m: unknown) => m),
  podarMencoes: vi.fn((_texto: string, m: unknown) => m),
  resolverMencao: vi.fn(() => null),
}));
vi.mock("@/lib/messaging/contact-card", () => ({ resolveSharedContact: vi.fn() }));

vi.mock("@/components/inbox/composer/DraftReplyButton", () => ({ DraftReplyButton: () => null }));
vi.mock("@/components/inbox/composer/ReplyReviewPanel", () => ({ ReplyReviewPanel: () => null }));
vi.mock("@/components/inbox/composer/TemplateMenu", () => ({
  resolveSlash: () => ({ open: false, query: "" }),
  TemplateMenu: () => null,
}));
vi.mock("@/components/inbox/composer/MentionMenu", () => ({
  resolverMencao: () => null,
  opcoesDeMencao: () => [],
  MentionMenu: () => null,
}));
vi.mock("@/components/inbox/composer/AttachMenu", () => ({ AttachMenu: () => null }));
vi.mock("@/components/inbox/composer/AttachmentPreviewDialog", () => ({
  AttachmentPreviewDialog: () => null,
}));
vi.mock("@/components/inbox/composer/ContactPickerDialog", () => ({
  ContactPickerDialog: () => null,
}));
vi.mock("@/components/inbox/composer/AudioRecorder", () => ({
  AudioRecorder: () => <button type="button" aria-label="Gravar áudio" />,
}));
vi.mock("@/components/inbox/composer/EmojiButton", () => ({ EmojiButton: () => null }));

import { Composer } from "./Composer";

const COMPLETO = "Escreva uma mensagem…";
const CURTO = "Mensagem…";

/**
 * A janela com a largura pedida. `matchMedia` responde às duas consultas que o
 * compositor faz: a faixa do rótulo (`min-width: 390px`) e o ponteiro grosso.
 * Um `MediaQueryList` que nunca emite `change` basta: a largura não muda no
 * meio de um caso.
 */
function janelaDe(largura: number) {
  vi.stubGlobal("innerWidth", largura);
  vi.stubGlobal(
    "matchMedia",
    (consulta: string) =>
      ({
        media: consulta,
        matches:
          consulta === "(min-width: 390px)"
            ? largura >= 390
            : consulta === "(pointer: coarse)"
              ? true
              : false,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
      }) as unknown as MediaQueryList,
  );
}

function renderizar() {
  return render(<Composer conversationId="conv-1" contactName="Rafael Melgaço" />);
}

function rotuloDoCampo(): string | null {
  return screen.getByRole("textbox").getAttribute("placeholder");
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("composer-placeholder-por-largura", () => {
  it("rotulo curto no celular e completo no desktop", () => {
    janelaDe(375);
    const celular = renderizar();
    expect(rotuloDoCampo()).toBe(CURTO);
    celular.unmount();

    janelaDe(320);
    const aparelhoPequeno = renderizar();
    expect(rotuloDoCampo()).toBe(CURTO);
    aparelhoPequeno.unmount();

    janelaDe(390);
    const limite = renderizar();
    expect(rotuloDoCampo()).toBe(COMPLETO);
    limite.unmount();

    janelaDe(1440);
    const desktop = renderizar();
    expect(rotuloDoCampo()).toBe(COMPLETO);
    desktop.unmount();
  });

  it("o «Enviar» tem o mesmo alvo de toque nas duas faixas", () => {
    for (const largura of [375, 1440]) {
      janelaDe(largura);
      const { unmount } = render(
        <Composer conversationId="conv-1" contactName="Rafael Melgaço" initialDraft="oi" />,
      );
      const enviar = screen.getByRole("button", { name: "Enviar" });
      const classes = enviar.getAttribute("class") ?? "";
      expect(classes).toContain("h-11");
      expect(classes).toContain("w-11");
      expect(classes).toContain("shrink-0");
      unmount();
    }
  });
});
