/**
 * #6262 — dois envios sobrepostos perdem o texto do primeiro que falha.
 *
 * O composer deixa digitar e enviar enquanto um envio está no ar. Quando A é
 * enviado, B é enviado e C fica no campo, os callbacks por chamada do `mutate`
 * do TanStack Query v5 só rodam para a ÚLTIMA chamada (B); se A falha depois,
 * o texto de A some do campo e não sobra nada para recuperar.
 *
 * Este arquivo monta o Composer REAL com `useSendMessage` e `useCreateNote`
 * REAIS sobre um `QueryClientProvider`, e segura:
 *   - A falha + B aceito → o campo termina com `A\nC`, nas duas ordens de resposta;
 *   - A e B falham → o campo termina com `A\nB\nC`, na ordem de ENVIO, nas duas
 *     ordens de resposta;
 *   - os controles de um envio só e do sucesso de A seguem como antes;
 *   - vale para resposta e para nota interna.
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/types";

const post = vi.fn();

vi.mock("@/lib/api/client", () => ({
  apiClient: {
    post: (...args: unknown[]) => post(...args),
    patch: vi.fn(),
  },
}));

vi.mock("@/components/feedback/ApiErrorToast", () => ({
  showApiError: vi.fn(),
}));

vi.mock("@/hooks/i18n/useT", () => ({
  useT: () => (texto: string) => texto,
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

type Deferido = {
  promise: Promise<{ data: { id: string; conversation_id: string; body: string } }>;
  resolver: (valor: { data: { id: string; conversation_id: string; body: string } }) => void;
  rejeitar: (erro: unknown) => void;
};

function criarDeferido(): Deferido {
  let resolver!: Deferido["resolver"];
  let rejeitar!: Deferido["rejeitar"];
  const promise = new Promise<{ data: { id: string; conversation_id: string; body: string } }>(
    (res, rej) => {
      resolver = res;
      rejeitar = rej;
    },
  );
  return { promise, resolver, rejeitar };
}

let pendentes: Deferido[] = [];

function renderComposer() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <Composer conversationId="conv-1" contactName="Rafael Melgaço" />
    </QueryClientProvider>,
  );
}

function campo(): HTMLTextAreaElement {
  return screen.getByLabelText("Mensagem") as HTMLTextAreaElement;
}

async function enviar(texto: string, totalEsperado: number) {
  fireEvent.change(campo(), { target: { value: texto } });
  fireEvent.click(screen.getByRole("button", { name: "Enviar" }));
  await waitFor(() => expect(pendentes).toHaveLength(totalEsperado));
}

async function digitar(texto: string) {
  fireEvent.change(campo(), { target: { value: texto } });
}

async function aceitar(indice: number, texto: string) {
  await act(async () => {
    pendentes[indice]!.resolver({
      data: { id: `msg-${texto}`, conversation_id: "conv-1", body: texto },
    });
    await Promise.resolve();
  });
}

async function falhar(indice: number) {
  await act(async () => {
    pendentes[indice]!.rejeitar(new ApiError(500, "internal_error", undefined, `req-${indice}`));
    await Promise.resolve();
  });
}

async function prepararDoisEnviosComRascunho(modo: "reply" | "note") {
  renderComposer();
  if (modo === "note") {
    fireEvent.click(screen.getByRole("button", { name: "Nota interna" }));
  }
  await enviar("A", 1);
  await enviar("B", 2);
  await digitar("C");
  expect(campo().value).toBe("C");
  expect(post.mock.calls[0]![0]).toBe(
    modo === "note" ? "/api/v1/conversations/conv-1/notes" : "/api/v1/messages",
  );
}

beforeEach(() => {
  post.mockReset();
  pendentes = [];
  post.mockImplementation(() => {
    const deferido = criarDeferido();
    pendentes.push(deferido);
    return deferido.promise;
  });
});

describe.each([
  { nome: "resposta", modo: "reply" as const },
  { nome: "nota interna", modo: "note" as const },
])("#6262 — envios sobrepostos em $nome", ({ modo }) => {
  it("A falha e B é aceito (A responde antes): A volta antes de C", async () => {
    await prepararDoisEnviosComRascunho(modo);

    await falhar(0);
    await aceitar(1, "B");

    await waitFor(() => expect(campo().value).toBe("A\nC"));
  });

  it("A falha e B é aceito (B responde antes): A volta antes de C", async () => {
    await prepararDoisEnviosComRascunho(modo);

    await aceitar(1, "B");
    await falhar(0);

    await waitFor(() => expect(campo().value).toBe("A\nC"));
  });

  it("A e B falham (A responde antes): os dois voltam na ordem de envio", async () => {
    await prepararDoisEnviosComRascunho(modo);

    await falhar(0);
    await falhar(1);

    await waitFor(() => expect(campo().value).toBe("A\nB\nC"));
  });

  it("A e B falham (B responde antes): os dois voltam na ordem de envio", async () => {
    await prepararDoisEnviosComRascunho(modo);

    await falhar(1);
    await falhar(0);

    await waitFor(() => expect(campo().value).toBe("A\nB\nC"));
  });

  it("CONTROLE: só A é enviado e falha → A volta antes de C", async () => {
    renderComposer();
    if (modo === "note") {
      fireEvent.click(screen.getByRole("button", { name: "Nota interna" }));
    }
    await enviar("A", 1);
    await digitar("C");

    await falhar(0);

    await waitFor(() => expect(campo().value).toBe("A\nC"));
  });

  it("CONTROLE: A é aceito e B falha → B volta antes de C, sem A", async () => {
    await prepararDoisEnviosComRascunho(modo);

    await aceitar(0, "A");
    await falhar(1);

    await waitFor(() => expect(campo().value).toBe("B\nC"));
  });
});

describe("#6262 — o que a pessoa mexeu no texto restaurado vale como está", () => {
  it("edita o A restaurado antes de B falhar: o texto editado sobrevive inteiro", async () => {
    await prepararDoisEnviosComRascunho("reply");
    await falhar(0);
    await waitFor(() => expect(campo().value).toBe("A\nC"));
    await digitar("Ax\nC");
    await falhar(1);
    await waitFor(() => expect(campo().value).not.toBe("Ax\nC"));
    expect(campo().value).toBe("B\nAx\nC");
  });
  it("apaga o A restaurado antes de B falhar: A não ressuscita", async () => {
    await prepararDoisEnviosComRascunho("reply");
    await falhar(0);
    await waitFor(() => expect(campo().value).toBe("A\nC"));
    await digitar("C");
    await falhar(1);
    await waitFor(() => expect(campo().value).not.toBe("C"));
    expect(campo().value).toBe("B\nC");
  });
  it("as duas falhas não reenviam nada", async () => {
    await prepararDoisEnviosComRascunho("reply");
    await falhar(0);
    await falhar(1);
    await waitFor(() => expect(campo().value).toBe("A\nB\nC"));
    await new Promise((r) => setTimeout(r, 50));
    expect(post).toHaveBeenCalledTimes(2);
  });
});
