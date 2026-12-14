import { act, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { forwardRef, useImperativeHandle, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_CHANNEL_PROVIDER } from "@/lib/channels/capabilities";

/**
 * O chat flutuante do funil: responder ao lead sem sair do quadro.
 *
 * O que estes casos prendem:
 *
 * 1. No funil, o clique na prévia do card abre a JANELA (não navega), com nome
 *    e número do contato, o fio e o compositor do Inbox.
 * 2. O elo continua sendo o Inbox: Ctrl/⌘+clique segue o `href`, e a janela tem
 *    a porta para a conversa completa.
 * 3. Minimizar esconde sem desmontar (o rascunho fica) e para de marcar como
 *    lida; fechar tira a janela e relê o quadro — sem navegação nenhuma.
 * 4. As travas do compositor vêm da MESMA função do Inbox.
 * 5. Fora do funil (sem provider), o card segue sendo só o elo de sempre.
 */
const push = vi.hoisted(() => vi.fn());
const markAsRead = vi.hoisted(() => vi.fn());
const composerProps = vi.hoisted(() => ({ ultimo: null as Record<string, unknown> | null }));
const conversaMock = vi.hoisted(() => ({
  data: {
    id: "conv-1",
    status: "open",
    is_group: false,
    contact_id: "contato-1",
    channel_session_id: "s1",
    assigned_to_user_id: "u1",
    assigned_to_user_name: "Leo",
    last_inbound_at: new Date().toISOString(),
    unread_count_for_assignee: 2,
    contacts: {
      id: "contato-1",
      name: "Maria Souza",
      display_name: null,
      phone_number: "5581999999999",
      is_blocked: true,
      is_anonymized: false,
      is_personal: false,
      tags: [],
    },
  } as Record<string, unknown> | undefined,
}));
// O canal vem da matriz de capacidades, nunca pelo nome; e fora do `vi.hoisted`,
// que roda antes dos imports.
conversaMock.data!.channel_sessions = {
  provider: DEFAULT_CHANNEL_PROVIDER,
  phone_number: null,
  display_name: null,
};

vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("next/link", () => ({
  default: ({ children, href, ...rest }: { children: React.ReactNode; href: string }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({
    user: { id: "u1", full_name: "Leo", support: null },
    activeOrg: { orgId: "org-1", interface_settings: {} },
  }),
}));
vi.mock("@/hooks/inbox/useConversation", () => ({
  useConversation: () => ({
    data: conversaMock.data,
    isPending: !conversaMock.data,
    error: null,
    refetch: vi.fn(),
  }),
  isNotFound: () => false,
}));
vi.mock("@/hooks/inbox/useMarkAsRead", () => ({ useMarkAsRead: markAsRead }));
vi.mock("@/hooks/inbox/useParticipantesDaConversa", () => ({
  useParticipantesDaConversa: () => ({ data: [] }),
}));
vi.mock("@/components/inbox/ChatThread", () => ({
  ChatThread: ({ conversationId }: { conversationId: string }) => (
    <div data-testid="fio-do-inbox">{conversationId}</div>
  ),
}));
vi.mock("@/components/inbox/JanelaFechadaAviso", () => ({ JanelaFechadaAviso: () => null }));
vi.mock("@/components/inbox/Composer", () => ({
  // O compositor de verdade é testado na suíte dele; aqui importa que ELE (e não
  // uma cópia) seja montado, com as travas certas, e que o rascunho sobreviva.
  Composer: forwardRef(function ComposerFalso(props: Record<string, unknown>, ref) {
    composerProps.ultimo = props;
    const guardado = props.rascunhoGuardado as { texto: string } | null;
    const [texto, setTexto] = useState(guardado?.texto ?? "");
    useImperativeHandle(ref, () => ({
      focus: () => {},
      guardarRascunho: () => ({
        texto,
        arquivos: [],
        legenda: null,
        modo: "reply",
        modoDosArquivos: "reply",
        mencoes: [],
        cursor: texto.length,
        sugestaoUsada: false,
      }),
    }));
    return (
      <textarea aria-label="resposta" value={texto} onChange={(e) => setTexto(e.target.value)} />
    );
  }),
}));

import { ConversaSlot } from "../ConversaSlot";
import { ChatFlutuanteProvider } from "./ChatFlutuante";

const conversa = {
  id: "conv-1",
  preview: "Quero saber o preço",
  last_message_at: "2026-10-01T12:00:00Z",
  unread: 2,
};

function montar(comProvider = true) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidar = vi.spyOn(qc, "invalidateQueries");
  const card = <ConversaSlot conversa={conversa} contactId="contato-1" phone="+5581999999999" />;
  const vista = render(
    <QueryClientProvider client={qc}>
      {comProvider ? (
        <ChatFlutuanteProvider pipelineId="funil-1">{card}</ChatFlutuanteProvider>
      ) : (
        card
      )}
    </QueryClientProvider>,
  );
  return { ...vista, invalidar };
}

beforeEach(() => {
  push.mockReset();
  markAsRead.mockReset();
  composerProps.ultimo = null;
});

describe("chat flutuante do funil", () => {
  it("o clique na prévia abre a janela sobre o quadro, sem navegar", () => {
    montar();
    const elo = screen.getByRole("link", { name: /Quero saber o preço/ });
    // O elo continua apontando para o Inbox — é ele que o Ctrl+clique segue.
    expect(elo).toHaveAttribute("href", "/app/inbox?id=conv-1");

    const clique = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    act(() => {
      elo.dispatchEvent(clique);
    });

    expect(clique.defaultPrevented).toBe(true);
    expect(push).not.toHaveBeenCalled();
    const janela = screen.getByRole("dialog", { name: "Conversa com Maria Souza" });
    expect(janela).toBeInTheDocument();
    expect(screen.getByTestId("chat-flutuante-nome")).toHaveTextContent("Maria Souza");
    expect(screen.getByTestId("chat-flutuante-telefone")).toHaveTextContent(/99999/);
    expect(screen.getByTestId("fio-do-inbox")).toHaveTextContent("conv-1");
    expect(screen.getByLabelText("resposta")).toBeInTheDocument();
    expect(screen.getByTestId("chat-flutuante-abrir-inbox")).toHaveAttribute(
      "href",
      "/app/inbox?id=conv-1",
    );
  });

  it("Ctrl/⌘+clique NÃO abre a janela: o navegador segue para o Inbox", () => {
    montar();
    const elo = screen.getByRole("link", { name: /Quero saber o preço/ });
    const clique = new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      button: 0,
      metaKey: true,
    });
    act(() => {
      elo.dispatchEvent(clique);
    });
    expect(clique.defaultPrevented).toBe(false);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("o compositor recebe as travas da mesma regra do Inbox", () => {
    montar();
    fireEvent.click(screen.getByRole("link", { name: /Quero saber o preço/ }));
    // O contato do mock está bloqueado: a frase é a mesma que o Inbox mostra.
    expect(composerProps.ultimo?.blockedReason).toBe(
      "Contato bloqueado — envio de mensagens desabilitado.",
    );
    expect(composerProps.ultimo?.conversationId).toBe("conv-1");
  });

  it("minimizar esconde sem perder o rascunho e para de marcar como lida", () => {
    montar();
    fireEvent.click(screen.getByRole("link", { name: /Quero saber o preço/ }));
    expect(markAsRead).toHaveBeenLastCalledWith("conv-1", 2);

    fireEvent.change(screen.getByLabelText("resposta"), { target: { value: "Oi, Maria!" } });
    fireEvent.click(screen.getByTestId("chat-flutuante-minimizar"));

    expect(screen.getByTestId("chat-flutuante")).toHaveAttribute("data-minimizada", "sim");
    expect(markAsRead).toHaveBeenLastCalledWith(null, 2);

    fireEvent.click(screen.getByRole("button", { name: "Restaurar conversa" }));
    expect(screen.getByTestId("chat-flutuante")).toHaveAttribute("data-minimizada", "nao");
    expect(screen.getByLabelText("resposta")).toHaveValue("Oi, Maria!");
  });

  it("fechar tira a janela, relê o quadro e devolve o rascunho ao reabrir", () => {
    const { invalidar } = montar();
    const elo = screen.getByRole("link", { name: /Quero saber o preço/ });
    fireEvent.click(elo);
    fireEvent.change(screen.getByLabelText("resposta"), { target: { value: "rascunho" } });

    fireEvent.click(screen.getByTestId("chat-flutuante-fechar"));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(push).not.toHaveBeenCalled();
    expect(invalidar).toHaveBeenCalledWith({ queryKey: ["board", "funil-1"] });

    fireEvent.click(elo);
    expect(screen.getByLabelText("resposta")).toHaveValue("rascunho");
  });

  it("fora do funil (sem provider), o card segue sendo o elo para o Inbox", () => {
    montar(false);
    const elo = screen.getByRole("link", { name: /Quero saber o preço/ });
    const clique = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    act(() => {
      elo.dispatchEvent(clique);
    });
    expect(clique.defaultPrevented).toBe(false);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(elo).toHaveAttribute("title", "Abrir esta conversa no Inbox");
  });
});
