/**
 * #6541 — enviar uma mensagem sem a assinatura do atendente pelo Inbox.
 *
 * O botão «Enviar» continua mandando a mensagem de sempre, sem o campo novo; o
 * menu ao lado dele oferece «Enviar sem assinatura», que põe
 * `sem_assinatura: true` no corpo do envio. A opção só existe em RESPOSTA —
 * nota interna não passa pelo canal e não tem assinatura para pular — e só
 * quando a organização assina as mensagens dos atendentes (`assinaHumanos`).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const { sendMutate, noteMutate } = vi.hoisted(() => ({
  sendMutate: vi.fn(),
  noteMutate: vi.fn(),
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

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));

vi.mock("@/lib/inbox/clipboard-image", () => ({
  imagemDoClipboard: vi.fn(() => null),
}));

vi.mock("@/lib/notifications/mentions", () => ({
  embutirMencoes: vi.fn((body: string) => body),
  podarMencoesDaEdicao: vi.fn((_antes: string, _depois: string, m: unknown) => m),
  podarMencoes: vi.fn((_texto: string, m: unknown) => m),
  resolverMencao: vi.fn(() => null),
}));

vi.mock("@/lib/messaging/contact-card", () => ({
  resolveSharedContact: vi.fn(),
}));

vi.mock("@/components/inbox/composer/ReplyReviewPanel", () => ({
  ReplyReviewPanel: () => null,
}));
vi.mock("@/components/inbox/composer/DraftReplyButton", () => ({
  DraftReplyButton: () => null,
}));
vi.mock("@/components/inbox/composer/TemplateMenu", () => ({
  resolveSlash: () => ({ open: false, query: "" }),
  TemplateMenu: () => null,
}));
vi.mock("@/components/inbox/composer/MentionMenu", () => ({
  resolverMencao: () => null,
  opcoesDeMencao: () => [],
  MentionMenu: () => null,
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

function renderComposer({ assinaHumanos = true }: { assinaHumanos?: boolean } = {}) {
  return render(
    <Composer conversationId="conv-1" contactName="Rafael Melgaço" assinaHumanos={assinaHumanos} />,
  );
}

async function digitar(texto: string) {
  fireEvent.change(screen.getByRole("textbox"), { target: { value: texto } });
}

beforeEach(() => {
  sendMutate.mockReset();
  noteMutate.mockReset();
});

describe("Composer — Enviar sem assinatura (#6541)", () => {
  it("o Enviar comum não manda o campo sem_assinatura", async () => {
    renderComposer();
    await digitar("oi");
    await userEvent.click(screen.getByRole("button", { name: "Enviar" }));

    const enviado = sendMutate.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(enviado.body).toBe("oi");
    expect(enviado).not.toHaveProperty("sem_assinatura");
  });

  it("a opção do botão de enviar manda sem_assinatura: true", async () => {
    renderComposer();
    await digitar("CHAVE-PIX-123");
    await userEvent.click(screen.getByRole("button", { name: "Opções de envio" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Enviar sem assinatura" }));

    expect(sendMutate).toHaveBeenCalledTimes(1);
    expect(sendMutate.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({ body: "CHAVE-PIX-123", sem_assinatura: true }),
    );
  });

  it("a nota interna não oferece a opção (não passa pelo canal)", async () => {
    renderComposer();
    await userEvent.click(screen.getByRole("button", { name: "Nota interna" }));
    await digitar("anotação");

    expect(screen.queryByRole("button", { name: "Opções de envio" })).toBeNull();
  });

  it("com a assinatura dos atendentes desligada (o padrão), o menu não aparece", async () => {
    renderComposer({ assinaHumanos: false });
    await digitar("oi");

    expect(screen.getByRole("button", { name: "Enviar" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Opções de envio" })).toBeNull();
  });
});
