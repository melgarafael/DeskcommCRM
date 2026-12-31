/**
 * A 768 PX O «ENVIAR» NÃO PODE SAIR PELA BORDA (#6134).
 *
 * Medido antes do conserto, com o CSS do produto compilado: a 768px a barra
 * lateral (240px) + o `p-6` do `<main>` + a lista (300px) deixam 180px para a
 * coluna da conversa e 156px para a linha de ações do compositor. Os quatro
 * botões de 44px — o alvo de toque que vale até o `lg:` — mais os vãos somam
 * 208px, e o campo ainda precisava de espaço. Como a linha não quebrava, o
 * excedente saía pela direita: o «Enviar» terminava em `x = 802` numa janela de
 * 768 (`right <= 768` falso, `elementFromPoint` no centro dele devolvia `null`).
 *
 * O jsdom NÃO faz layout: aqui se prende a REGRA que impede o corte, não o
 * pixel. Quem mediu o pixel foi o Chromium com o `app/globals.css` compilado
 * (768, 820, 900, 1023, 1024 e 1280), e o que fica para a tela real é o
 * conferir do PR. O que este arquivo garante é que a regra não pode ser
 * desfeita sem alguém ver:
 *
 *   1. a LINHA declara `flex-wrap` — sem ele o mínimo dela é a SOMA dos itens,
 *      e o excedente volta a empurrar o último botão para fora;
 *   2. o CAMPO e a AÇÃO DE ENVIO são o MESMO item da linha (o grupo), e o grupo
 *      tem `basis-` própria: é isso que faz os dois descerem juntos, em vez de
 *      o campo caber na primeira linha e o botão descer sozinho;
 *   3. o campo tem PISO (`min-w-`) — sem ele o `flex-1` iria a zero na segunda
 *      linha e o grupo desceria com um campo de 26px;
 *   4. o «Enviar» continua com o alvo de 44px (`h-11 w-11`) e `shrink-0`: o
 *      conserto não comprou espaço encolhendo o alvo de toque.
 */
import { describe, it, expect, vi } from "vitest";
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

// Os filhos que trazem consulta/mutação própria viram placeholders: o que este
// arquivo mede é a ESTRUTURA da linha de ações, e o `AttachMenu`/`EmojiButton`
// têm testes próprios. Os que fazem parte da medição (o campo e o «Enviar»)
// são os REAIS — inclusive o `Button` do design system, com o alvo de 44px.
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
// O gravador de áudio fica: ele é o irmão do «Enviar» dentro do grupo, e o
// `active` o monta quando o campo está vazio — o caso do compositor parado.
vi.mock("@/components/inbox/composer/AudioRecorder", () => ({
  AudioRecorder: () => <button type="button" aria-label="Gravar áudio" />,
}));
vi.mock("@/components/inbox/composer/EmojiButton", () => ({ EmojiButton: () => null }));

import { Composer } from "./Composer";

function classes(el: Element | null): string {
  return el?.getAttribute("class") ?? "";
}

/** O compositor com texto no campo: é o estado em que o «Enviar» aparece. */
function renderComComTexto() {
  return render(
    <Composer conversationId="conv-1" contactName="Rafael Melgaço" initialDraft="oi" />,
  );
}

/** Campo → grupo (campo + envio) → linha — a árvore que a quebra usa. */
function arvoreDaAcao() {
  const campo = screen.getByRole("textbox");
  const grupo = campo.parentElement;
  const linha = grupo?.parentElement ?? null;
  return { campo, grupo, linha };
}

describe("a linha de ações do compositor a 768px (#6134)", () => {
  it("a linha quebra em vez de empurrar o último botão para fora", () => {
    renderComComTexto();
    const { linha } = arvoreDaAcao();

    // `@container`: é desta linha (não da janela) que o botão de agendadas lê
    // a largura; `flex-wrap`: sem ele o mínimo da linha é a SOMA dos itens.
    expect(classes(linha)).toContain("@container");
    expect(classes(linha)).toContain("flex-wrap");
  });

  it("o campo e o «Enviar» são o mesmo item da linha, com base própria", () => {
    renderComComTexto();
    const { campo, grupo, linha } = arvoreDaAcao();
    const enviar = screen.getByRole("button", { name: "Enviar" });

    // O grupo: se o campo e o envio fossem irmãos soltos na linha, existiria a
    // faixa em que o campo cabe e o botão não — e ele desceria sozinho.
    expect(grupo).not.toBe(linha);
    expect(enviar.parentElement).toBe(grupo);
    expect(campo.parentElement).toBe(grupo);

    // `basis-` é o que a quebra lê como tamanho hipotético do grupo; sem ele
    // (`flex-1` puro, base 0) a linha nunca quebra e o corte volta.
    expect(classes(grupo)).toContain("basis-[");
    expect(classes(grupo)).toContain("min-w-0");
  });

  it("o campo tem piso: na segunda linha ele não vai a zero", () => {
    renderComComTexto();
    const { campo } = arvoreDaAcao();
    expect(classes(campo)).toContain("flex-1");
    expect(classes(campo)).toMatch(/\bmin-w-\S+/);
  });

  it("o «Enviar» não comprou espaço encolhendo o alvo de toque", () => {
    renderComComTexto();
    const enviar = screen.getByRole("button", { name: "Enviar" });
    // 44px até o `lg:` — a mesma cerca de alvo de toque do resto do compositor.
    expect(classes(enviar)).toContain("h-11");
    expect(classes(enviar)).toContain("w-11");
    expect(classes(enviar)).toContain("shrink-0");
  });
});
