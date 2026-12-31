/**
 * A FAIXA DE RITMO aparece no limite e NÃO segura o envio (#5893).
 *
 * O caso medido: 81 conversas novas num dia e 29 numa hora no mesmo número, e
 * nenhum sinal na tela. O produto desta entrega é a faixa — e a promessa que ela
 * não pode quebrar é a outra metade do pedido: quem está atendendo continua
 * podendo enviar.
 *
 * Por isso o caso de tela monta a faixa e o COMPOSITOR DE VERDADE lado a lado,
 * com a contagem já acima do recomendado: o botão Enviar tem de estar
 * habilitado e o clique tem de chegar ao envio. Um teste que só olhasse a faixa
 * passaria mesmo que alguém a pusesse como bloqueio em volta do compositor.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AvaliacaoDoRitmo } from "@/lib/messaging/ritmo-de-conversas-novas";

let ritmo: AvaliacaoDoRitmo | null = null;

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));

vi.mock("@/hooks/inbox/useRitmoDeConversasNovas", () => ({
  CHAVE_DO_RITMO_DE_CONVERSAS_NOVAS: "ritmo-de-conversas-novas",
  useRitmoDeConversasNovas: () => ({ data: ritmo }),
}));

// ─── O compositor de verdade, com os filhos de tela neutralizados ───────────
// Mesmo tratamento do `Composer.test.tsx`: o que se mede aqui é o estado do
// botão e o envio, não os diálogos.
const { sendMutate } = vi.hoisted(() => ({ sendMutate: vi.fn() }));

vi.mock("@/hooks/inbox/useSendMessage", () => ({
  useSendMessage: () => ({ mutate: sendMutate, isPending: false }),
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
vi.mock("@/hooks/inbox/useAssignableMembers", () => ({ useAssignableMembers: () => ({ data: [] }) }));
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
vi.mock("@/components/inbox/composer/ReplyReviewPanel", () => ({ ReplyReviewPanel: () => null }));
vi.mock("@/components/inbox/composer/DraftReplyButton", () => ({ DraftReplyButton: () => null }));
vi.mock("@/components/inbox/composer/TemplateMenu", () => ({
  resolveSlash: (text: string) =>
    text.startsWith("/") && !/\s/.test(text.slice(1))
      ? { open: true, query: text.slice(1) }
      : { open: false, query: "" },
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
vi.mock("@/components/inbox/composer/ContactPickerDialog", () => ({ ContactPickerDialog: () => null }));
vi.mock("@/components/inbox/composer/AudioRecorder", () => ({ AudioRecorder: () => null }));
vi.mock("@/components/inbox/composer/EmojiButton", () => ({ EmojiButton: () => null }));

import { Composer } from "./Composer";
import { AvisoDeRitmo } from "./AvisoDeRitmo";

function avaliacao(over: Partial<AvaliacaoDoRitmo> = {}): AvaliacaoDoRitmo {
  return {
    nivel: "atencao",
    aquecido: false,
    limites: { porHora: 5, porDia: 20 },
    contagem: { hora: 4, dia: 6 },
    janela: "hora",
    ...over,
  };
}

beforeEach(() => {
  ritmo = null;
  sendMutate.mockReset();
});

describe("AvisoDeRitmo — o sinal que faltava (#5893)", () => {
  it("no limiar da HORA, mostra a contagem e o limite da hora", () => {
    ritmo = avaliacao();
    render(<AvisoDeRitmo conversationId="conv-1" />);
    const faixa = screen.getByTestId("aviso-de-ritmo");
    expect(faixa).toHaveAttribute("data-janela", "hora");
    expect(faixa).toHaveTextContent("4 de 5 conversas novas na última hora.");
    // O texto precisa dizer que o envio segue — um aviso sem isso ensina a
    // procurar um botão de liberar que não existe.
    expect(faixa).toHaveTextContent("O envio continua liberado.");
  });

  it("na janela do DIA, diz 24 horas", () => {
    ritmo = avaliacao({ janela: "dia", contagem: { hora: 1, dia: 16 } });
    render(<AvisoDeRitmo conversationId="conv-1" />);
    expect(screen.getByTestId("aviso-de-ritmo")).toHaveTextContent(
      "16 de 20 conversas novas nas últimas 24 horas.",
    );
  });

  it("abaixo do limiar não desenha nada (faixa permanente vira mobília)", () => {
    ritmo = avaliacao({ nivel: "ok", janela: null, contagem: { hora: 1, dia: 2 } });
    render(<AvisoDeRitmo conversationId="conv-1" />);
    expect(screen.queryByTestId("aviso-de-ritmo")).toBeNull();
  });

  it("canal sem risco de ban (`ritmo: null`) não desenha nada", () => {
    ritmo = null;
    render(<AvisoDeRitmo conversationId="conv-1" />);
    expect(screen.queryByTestId("aviso-de-ritmo")).toBeNull();
  });

  it("com a faixa acesa, o compositor continua enviando — avisar NUNCA bloqueia", async () => {
    ritmo = avaliacao({ contagem: { hora: 12, dia: 40 }, limites: { porHora: 5, porDia: 20 } });
    render(
      <>
        <AvisoDeRitmo conversationId="conv-1" />
        <Composer conversationId="conv-1" initialDraft="" contactName="Rafael Melgaço" />
      </>,
    );

    // A faixa está na tela…
    expect(screen.getByTestId("aviso-de-ritmo")).toBeInTheDocument();
    // …e o envio segue disponível: campo editável, e o botão de enviar nasce
    // habilitado quando há texto (é o `mostrarEnviar` do compositor).
    const campo = screen.getByRole("textbox");
    expect(campo).toBeEnabled();
    fireEvent.change(campo, { target: { value: "Oi! Tudo bem?" } });
    const enviar = screen.getByRole("button", { name: /enviar/i });
    expect(enviar).toBeEnabled();

    await userEvent.click(enviar);
    expect(sendMutate).toHaveBeenCalledTimes(1);
    expect(sendMutate.mock.calls[0]![0]).toMatchObject({
      conversation_id: "conv-1",
      body: "Oi! Tudo bem?",
    });
  });
});
