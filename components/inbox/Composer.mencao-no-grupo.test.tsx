/**
 * O `@` da RESPOSTA em grupo (#5879), pela tela: digitar `@`, escolher na
 * lista de participantes e enviar. O que sai para `useSendMessage` é o corpo
 * com `@<dígitos>` e a lista de JIDs — o mesmo par que a rota valida e o canal
 * leva ao WhatsApp. Menu e régua de menção são os REAIS; só a lista de
 * participantes (que viria do WhatsApp) é dublada.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const { sendMutate, noteMutate } = vi.hoisted(() => ({
  sendMutate: vi.fn(),
  noteMutate: vi.fn(),
}));

const ANA = { jid: "10000000000001@lid", lid: "10000000000001", phone: "+5511900000001", name: "Ana Souza" };
const BRUNO = { jid: "20000000000002@lid", lid: "20000000000002", phone: "+5511900000002", name: null };

const { membrosChamado } = vi.hoisted(() => ({ membrosChamado: vi.fn() }));
vi.mock("@/hooks/inbox/useMembrosDoGrupo", () => ({
  useMembrosDoGrupo: (conversationId: string, enabled: boolean) => {
    membrosChamado(conversationId, enabled);
    return { data: enabled ? [ANA, BRUNO] : undefined, isLoading: false };
  },
}));

vi.mock("@/hooks/i18n/useT", () => ({
  useT: () => (texto: string) => texto,
}));

vi.mock("@/hooks/inbox/useSendMessage", () => ({
  useSendMessage: () => ({ mutate: sendMutate, isPending: false }),
}));

vi.mock("@/hooks/inbox/useCreateNote", () => ({
  useCreateNote: () => ({ mutate: noteMutate, isPending: false }),
}));

vi.mock("@/hooks/inbox/useUploadMedia", () => ({
  useUploadMedia: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

// A consulta do rascunho assistido (issue #3027) mora num hook próprio, e este
// arquivo não monta `QueryClientProvider`: mockar aqui é o mesmo tratamento que
// outros hooks do compositor recebem. O bloco passa a ser decidido por
// `sugestao` (o mesmo sinal do painel), e quem prova a decisão é
// `Composer.sugestao.test.tsx`, com o painel REAL montado sobre uma consulta
// de verdade.
vi.mock("@/hooks/inbox/useRascunhoAssistido", () => ({
  useRascunhoAssistido: () => ({ sugestao: undefined, invalidar: () => {} }),
}));

vi.mock("@/hooks/inbox/useAssignableMembers", () => ({
  useAssignableMembers: () => ({ data: [] }),
}));

vi.mock("@/hooks/inbox/useMessageTemplates", () => ({
  useMessageTemplates: () => ({ data: [], isLoading: false }),
  // Sem grupo (#3245): a barra e o slash-menu são os de antes dos grupos, que é
  // o caminho que estes casos medem.
  useGruposDeRespostas: () => ({ data: [] }),
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));

vi.mock("@/lib/inbox/clipboard-image", () => ({
  imagemDoClipboard: vi.fn(() => null),
}));



vi.mock("@/lib/messaging/contact-card", () => ({
  resolveSharedContact: vi.fn(),
}));

// Os filhos do compositor são render de tela: o que este teste mede é o corpo que
// SAI do `handleSubmit`, então cada um vira um placeholder sem comportamento.
vi.mock("@/components/inbox/composer/ReplyReviewPanel", () => ({
  ReplyReviewPanel: () => null,
}));
// Os dois lados da assistência viram placeholders aqui: este arquivo mede o
// corpo que SAI do `handleSubmit`, e o `DraftReplyButton` real traria uma
// `useMutation` (e o `QueryClient` que este arquivo não monta) para dentro da
// medição. A decisão de qual dos dois aparece — com o painel e o botão REAIS —
// é medida em `Composer.sugestao.test.tsx`.
vi.mock("@/components/inbox/composer/DraftReplyButton", () => ({
  DraftReplyButton: () => null,
}));
vi.mock("@/components/inbox/composer/TemplateMenu", () => ({
  resolveSlash: (text: string) => {
    if (!text.startsWith("/")) return { open: false, query: "" };
    const rest = text.slice(1);
    if (/\s/.test(rest)) return { open: false, query: "" };
    return { open: true, query: rest };
  },
  TemplateMenu: () => null,
}));

vi.mock("@/components/inbox/composer/AttachMenu", () => ({
  AttachMenu: () => null,
}));
vi.mock("@/components/inbox/composer/AttachmentPreviewDialog", () => ({
  AttachmentPreviewDialog: () => null,
}));
vi.mock("@/components/inbox/composer/ContactPickerDialog", () => ({
  ContactPickerDialog: () => null,
}));
vi.mock("@/components/inbox/composer/AudioRecorder", () => ({
  AudioRecorder: () => null,
}));
vi.mock("@/components/inbox/composer/EmojiButton", () => ({
  EmojiButton: () => null,
}));

import { Composer } from "./Composer";

function digitar(texto: string) {
  fireEvent.change(screen.getByRole("textbox"), { target: { value: texto } });
}

beforeEach(() => {
  sendMutate.mockReset();
  noteMutate.mockReset();
  membrosChamado.mockReset();
});

describe("o @ da resposta em grupo", () => {
  it("abre a lista de PARTICIPANTES, com 'todos' no topo", () => {
    render(<Composer conversationId="conv-1" mencaoNoGrupo />);
    digitar("@");
    const lista = screen.getByRole("listbox", { name: "Participantes para mencionar" });
    const opcoes = Array.from(lista.querySelectorAll('[role="option"]')).map((o) => o.textContent);
    expect(opcoes[0]).toContain("todos");
    expect(opcoes.join(" ")).toContain("Ana Souza");
    // Quem não é contato aparece pelo telefone — o LID nunca vai à tela.
    expect(opcoes.join(" ")).toContain("+5511900000002");
    expect(opcoes.join(" ")).not.toContain(BRUNO.lid);
  });

  it("escolher e enviar: o corpo leva @<dígitos> e a lista leva o JID", async () => {
    render(<Composer conversationId="conv-1" mencaoNoGrupo />);
    digitar("@an");
    await userEvent.click(screen.getByRole("option", { name: /Ana Souza/ }));
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("@Ana Souza ");
    digitar("@Ana Souza segue o edital");
    await userEvent.click(screen.getByRole("button", { name: /enviar/i }));

    expect(sendMutate).toHaveBeenCalledTimes(1);
    const corpo = sendMutate.mock.calls[0]?.[0] as { body: string; mentions?: string[] };
    expect(corpo.body).toBe(`@${ANA.lid} segue o edital`);
    expect(corpo.mentions).toEqual([ANA.jid]);
  });

  it("'todos' fica escrito e menciona o grupo inteiro", async () => {
    render(<Composer conversationId="conv-1" mencaoNoGrupo />);
    digitar("@tod");
    await userEvent.click(screen.getByRole("option", { name: /todos/ }));
    digitar("@todos prazo amanhã");
    await userEvent.click(screen.getByRole("button", { name: /enviar/i }));

    const corpo = sendMutate.mock.calls[0]?.[0] as { body: string; mentions?: string[] };
    expect(corpo.body).toBe("@todos prazo amanhã");
    expect(corpo.mentions).toEqual([ANA.jid, BRUNO.jid]);
  });

  it("Enter com a lista aberta ESCOLHE — não envia o @ pela metade", () => {
    render(<Composer conversationId="conv-1" mencaoNoGrupo />);
    digitar("@an");
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    expect(sendMutate).not.toHaveBeenCalled();
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("@Ana Souza ");
  });

  it("CONTROLE: fora de grupo, o @ da resposta é texto comum e não busca participantes", async () => {
    render(<Composer conversationId="conv-1" />);
    digitar("@an oi");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(membrosChamado.mock.calls.every(([, enabled]) => enabled === false)).toBe(true);
    await userEvent.click(screen.getByRole("button", { name: /enviar/i }));
    const corpo = sendMutate.mock.calls[0]?.[0] as { body: string; mentions?: string[] };
    expect(corpo.body).toBe("@an oi");
    expect(corpo).not.toHaveProperty("mentions");
  });

  it("CONTROLE: em grupo, mensagem sem menção sai sem o campo", async () => {
    render(<Composer conversationId="conv-1" mencaoNoGrupo />);
    digitar("bom dia");
    await userEvent.click(screen.getByRole("button", { name: /enviar/i }));
    expect(sendMutate.mock.calls[0]?.[0]).not.toHaveProperty("mentions");
  });
});
