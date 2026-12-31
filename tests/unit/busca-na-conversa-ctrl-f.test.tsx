import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ConversationHeader } from "@/components/inbox/ConversationHeader";
import type { ConversationWithContact } from "@/hooks/inbox/useConversationsRealtime";

/**
 * O ATALHO QUE TORNA A LUPA DESCOBRÍVEL (#5978, item 2).
 *
 * O relato da comunidade: a lupa de "Buscar nesta conversa" existia desde a
 * #1793 e o membro só a achou dois meses depois. O que ele TENTOU primeiro foi
 * `Ctrl+F` — e recebeu o "localizar" do navegador, que só acha o que está
 * pintado na tela. O cabeçalho agora abre a mesma busca do clique, e o `title`
 * do botão anuncia o atalho.
 *
 * O que este arquivo mede, e por que cada caso discrimina:
 *
 *   1. `Ctrl+F`/`Cmd+F` chamam o MESMO `onBuscar` da lupa e o evento é
 *      PREVENIDO — sem o `preventDefault` os dois "localizar" abririam juntos.
 *   2. Com o foco num campo de texto o atalho NÃO age e o evento segue livre:
 *      quem está escrevendo não pode ver o texto ir para outro campo.
 *   3. Com um diálogo aberto o atalho também não age (o campo abriria por
 *      baixo do modal).
 *   4. O botão anuncia o atalho no `title` sem RENOMEAR o nome acessível — é o
 *      `aria-label` que o e2e e a régua do #3003 procuram.
 */

const onBuscar = vi.hoisted(() => vi.fn());

vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({ user: { id: "u1", support: null }, activeOrg: { orgId: "org-1", role: "admin" } }),
}));
vi.mock("@/hooks/inbox/useClaimConversation", () => ({
  useClaimConversation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/inbox/useReleaseConversation", () => ({
  useReleaseConversation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/inbox/useCloseConversation", () => ({
  useCloseConversation: () => ({ mutate: vi.fn(), isPending: false }),
  useReopenConversation: () => ({ mutate: vi.fn(), isPending: false }),
  useArchiveConversation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/inbox/useResumeAiAttendance", () => ({
  useResumeAiAttendance: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/inbox/usePauseAiAttendance", () => ({
  usePauseAiAttendance: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/inbox/useIaComDono", () => ({
  useIaComDono: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/contacts/usePersonalContact", () => ({
  useMarkPersonalContact: () => ({ mutate: vi.fn(), isPending: false }),
  useUnmarkPersonalContact: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/ai/useAutomaticoAtivo", () => ({
  useAutomaticoAtivo: () => ({ data: false }),
}));
vi.mock("@/hooks/inbox/useEnderecoDaResposta", () => ({
  useEnderecoDaResposta: () => ({ data: undefined }),
}));
vi.mock("@/components/kanban/OwnerBadge", () => ({ OwnerBadge: () => null }));
vi.mock("@/components/inbox/FaixaDaCarteira", () => ({ FaixaDaCarteira: () => null }));
vi.mock("@/components/inbox/ReassignDialog", () => ({ ReassignDialog: () => null }));
vi.mock("@/components/inbox/SnoozeButton", () => ({ SnoozeButton: () => null }));
vi.mock("@/components/inbox/JanelaSelo", () => ({ JanelaSelo: () => null }));
vi.mock("@/components/inbox/ChannelLogo", () => ({ ChannelLogo: () => null }));
vi.mock("@/components/inbox/ParticipantesDaConversa", () => ({
  ParticipantesDaConversa: () => null,
  DialogoDeConvite: () => null,
}));
vi.mock("@/components/voice/DialButton", () => ({ DialButton: () => null }));
vi.mock("@/components/inbox/VideoCallButton", () => ({ VideoCallButton: () => null }));

function conversa(): ConversationWithContact {
  return {
    id: "conv-1",
    organization_id: "org-1",
    contact_id: "contato-1",
    channel_session_id: "sess-1",
    channel: "whatsapp",
    status: "open",
    status_changed_at: new Date().toISOString(),
    service_revision: 3,
    assigned_to_user_id: null,
    assigned_to_user_name: null,
    assignee_kind: null,
    assigned_at: null,
    last_inbound_at: null,
    last_outbound_at: null,
    last_message_at: null,
    last_message_preview: null,
    unread_count_for_assignee: 0,
    is_group: false,
    group_chat_id: null,
    tags: [],
    metadata: {},
    snooze_until: null,
    contacts: null,
    channel_sessions: null,
  } as unknown as ConversationWithContact;
}

/** O botão da lupa, ancorado no `data-testid` — nunca por índice (#3003). */
function lupa(): HTMLElement {
  return screen.getByTestId("buscar-na-conversa");
}

beforeEach(() => {
  onBuscar.mockReset();
});

describe("Ctrl/Cmd+F abre a busca dentro da conversa (#5978)", () => {
  it("Ctrl+F chama a busca da lupa e impede o 'localizar' do navegador", () => {
    render(<ConversationHeader conversation={conversa()} onBuscar={onBuscar} />);
    expect(onBuscar).not.toHaveBeenCalled();

    // `fireEvent.keyDown` devolve `false` quando o handler chamou
    // `preventDefault()`: é essa a prova de que o navegador não abre o dele.
    const seguiuAdiante = fireEvent.keyDown(window, { key: "f", ctrlKey: true });
    expect(onBuscar).toHaveBeenCalledTimes(1);
    expect(seguiuAdiante, "o atalho deixou o 'localizar' do navegador abrir junto").toBe(false);
  });

  it("Cmd+F (Mac) faz o mesmo", () => {
    render(<ConversationHeader conversation={conversa()} onBuscar={onBuscar} />);
    const seguiuAdiante = fireEvent.keyDown(window, { key: "f", metaKey: true });
    expect(onBuscar).toHaveBeenCalledTimes(1);
    expect(seguiuAdiante).toBe(false);
  });

  it("um 'f' sem Ctrl/Cmd não abre nada", () => {
    render(<ConversationHeader conversation={conversa()} onBuscar={onBuscar} />);
    fireEvent.keyDown(window, { key: "f" });
    expect(onBuscar).not.toHaveBeenCalled();
  });

  it("com o foco num campo de texto, Ctrl+F não abre a busca (e o navegador fica livre)", () => {
    render(
      <>
        <textarea aria-label="campo de texto" />
        <ConversationHeader conversation={conversa()} onBuscar={onBuscar} />
      </>,
    );
    const campo = screen.getByLabelText("campo de texto");
    campo.focus();
    expect(campo).toHaveFocus();

    const seguiuAdiante = fireEvent.keyDown(window, { key: "f", ctrlKey: true });
    expect(onBuscar).not.toHaveBeenCalled();
    expect(seguiuAdiante, "o atalho sequestrou o Ctrl+F de quem estava escrevendo").toBe(true);
  });

  it("com um diálogo aberto, Ctrl+F não abre a busca por baixo do modal", () => {
    render(
      <>
        <div role="dialog" aria-modal="true" aria-label="Fechar conversa?" />
        <ConversationHeader conversation={conversa()} onBuscar={onBuscar} />
      </>,
    );
    fireEvent.keyDown(window, { key: "f", ctrlKey: true });
    expect(onBuscar).not.toHaveBeenCalled();
  });

  it("sem busca disponível (cabeçalho sem `onBuscar`) o atalho não existe", () => {
    render(<ConversationHeader conversation={conversa()} />);
    expect(() => lupa()).toThrow();
    fireEvent.keyDown(window, { key: "f", ctrlKey: true });
    expect(onBuscar).not.toHaveBeenCalled();
  });
});

describe("o atalho no title da lupa (#5978)", () => {
  it("o botão anuncia o atalho, sem renomear o nome acessível", () => {
    render(<ConversationHeader conversation={conversa()} onBuscar={onBuscar} />);
    const botao = lupa();

    expect(botao.getAttribute("title")).toBe("Buscar nesta conversa (Ctrl+F)");
    // O nome acessível continua o de sempre: e2e e #3003 procuram por ele.
    expect(screen.getByRole("button", { name: "Buscar nesta conversa" })).toBe(botao);
  });

  it("com a busca aberta o atalho não fecha o campo — quem fecha é a lupa e o Esc", () => {
    render(<ConversationHeader conversation={conversa()} onBuscar={onBuscar} buscaAberta />);
    fireEvent.keyDown(window, { key: "f", ctrlKey: true });
    expect(onBuscar).not.toHaveBeenCalled();
    expect(lupa()).toHaveAttribute("aria-expanded", "true");
  });
});
