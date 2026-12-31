/**
 * O RÓTULO DO COMPOSITOR SAI DA ÁREA ÚTIL REAL DO CAMPO (#6181).
 *
 * ─── O defeito ──────────────────────────────────────────────────────────────
 *
 * O compositor tem uma linha só: Anexar (44) + Emoji (44) + «Sugerir resposta»
 * (36) + campo + Gravar áudio (44). Numa instalação nova a área útil do campo
 * (clientWidth menos o `padding` de 12px de cada lado) fica em 70px a 320,
 * 125px a 375 e 140px a 390. O texto completo «Escreva uma mensagem…» mede
 * ~180px na Atkinson 16px; o curto «Mensagem…» mede 89px. O corte por LARGURA
 * DA JANELA (390px) mostrava o completo a 390 — onde só há 140px úteis — e o
 * curto a 320 — onde 89px não cabem em 70px. Em ambos o placeholder quebrava
 * em duas linhas dentro de um campo de uma linha só (scrollHeight 64 contra
 * clientHeight 42).
 *
 * ─── O que este arquivo prende ──────────────────────────────────────────────
 *
 * jsdom NÃO faz layout: `clientWidth` é 0 e não há canvas. Aqui se simula a
 * GEOMETRIA do campo (clientWidth = área útil + 24px de padding) e o
 * `ResizeObserver`, e se prende a REGRA — qual rótulo cada área útil recebe e
 * que ela acompanha o redimensionamento do CAMPO. A janela fica em 1440px nos
 * casos estreitos de propósito: se o rótulo voltar a depender de `matchMedia`,
 * esses casos ficam vermelhos. O pixel real (o texto cortado cabendo na área)
 * é do canvas do Chromium na prova do mantenedor.
 *
 * A área útil 1440px representa o campo largo do desktop; 70, 125 e 140 são as
 * medidas de 320, 375 e 390. A 70 o curto é cortado com reticências — o mesmo
 * padrão de corte declarado do repositório (`truncar()`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";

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
/** `px-3` do campo: 12px de cada lado, descontados do `clientWidth`. */
const PADDING = 12;
/**
 * Largura conservadora de um caractere na Atkinson 16px (o PR mediu 89px em 9
 * caracteres; 11px deixa folga para o corte caber de verdade).
 */
const PX_POR_CARACTERE = 11;

/** A área útil que o campo tem no cenário corrente. */
let areaUtil = 140;
/** Aciona o callback do ResizeObserver observado pelo hook. */
let avisarResize: (() => void) | null = null;

class ResizeObserverFalso {
  private readonly cb: ResizeObserverCallback;

  constructor(cb: ResizeObserverCallback) {
    this.cb = cb;
  }

  // O callback só fica armado quando o campo é OBSERVADO: sem o `observe()`
  // o hook não acompanharia o redimensionamento, e o teste tem de ver isso.
  observe() {
    avisarResize = () => {
      this.cb([], this as unknown as ResizeObserver);
    };
  }
  unobserve() {}
  disconnect() {}
}

/**
 * A janela NÃO decide o rótulo; `matchMedia` só continua dublado porque o
 * compositor o consulta em outros pontos (o ponteiro do Enter). Em 1440 a
 * consulta `(min-width: 390px)` responde `true` — se o corte voltar a olhar a
 * janela, os casos de 70/125/140 falham.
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

beforeEach(() => {
  areaUtil = 140;
  avisarResize = null;
  janelaDe(1440);
  vi.stubGlobal("ResizeObserver", ResizeObserverFalso);
  // clientWidth do textarea = área útil + os dois paddings de 12px.
  vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(
    () => areaUtil + PADDING * 2,
  );
  const estiloOriginal = window.getComputedStyle.bind(window);
  vi.spyOn(window, "getComputedStyle").mockImplementation((el) =>
    el instanceof HTMLTextAreaElement
      ? ({ paddingLeft: `${PADDING}px`, paddingRight: `${PADDING}px` }) as CSSStyleDeclaration
      : estiloOriginal(el),
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("composer-placeholder-por-largura", () => {
  it("em 140 (390) usa o curto; em 125 (375) mantém o curto; em 70 (320) corta; em 1440 usa o completo", () => {
    // A janela é larga (1440) em todos os casos de propósito: quem escolhe é a
    // área útil do campo, nunca `(min-width: 390px)`.
    areaUtil = 140;
    const limite = renderizar();
    expect(rotuloDoCampo()).toBe(CURTO);
    limite.unmount();

    areaUtil = 125;
    const celular = renderizar();
    expect(rotuloDoCampo()).toBe(CURTO);
    celular.unmount();

    areaUtil = 70;
    const aparelhoPequeno = renderizar();
    const em70 = rotuloDoCampo();
    expect(em70).not.toBe(COMPLETO);
    expect(em70).not.toBe(CURTO);
    expect(em70).toMatch(/…$/);
    // O corte cabe em 70px: cada caractere vale, no máximo, 11px.
    expect(em70?.length).toBeLessThanOrEqual(Math.floor(70 / PX_POR_CARACTERE));
    expect(em70).toBe("Mensa…");
    aparelhoPequeno.unmount();

    areaUtil = 1440;
    const desktop = renderizar();
    expect(rotuloDoCampo()).toBe(COMPLETO);
    desktop.unmount();
  });

  it("acompanha o redimensionamento real do campo pelo ResizeObserver", () => {
    areaUtil = 1440;
    const tela = renderizar();
    expect(rotuloDoCampo()).toBe(COMPLETO);

    areaUtil = 140;
    act(() => avisarResize?.());
    expect(rotuloDoCampo()).toBe(CURTO);

    areaUtil = 70;
    act(() => avisarResize?.());
    expect(rotuloDoCampo()).not.toBe(COMPLETO);
    expect(rotuloDoCampo()).not.toBe(CURTO);
    expect(rotuloDoCampo()).toMatch(/…$/);

    areaUtil = 1440;
    act(() => avisarResize?.());
    expect(rotuloDoCampo()).toBe(COMPLETO);
    tela.unmount();
  });

  it("o «Enviar» tem o mesmo alvo de toque nas duas faixas", () => {
    for (const largura of [125, 1440]) {
      areaUtil = largura;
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
