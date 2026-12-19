/**
 * 18/12 — ABRIR NÃO MARCA COMO LIDA. O gesto mora no cabeçalho: um botão que
 * marca como lida (conversa em negrito) ou como não lida (conversa já lida).
 * O teste de que ABRIR não dispara leitura está em
 * `tests/unit/abrir-conversa-nao-marca-lida.test.tsx`.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ConversationHeader } from "./ConversationHeader";
import type { ConversationWithContact } from "@/hooks/inbox/useConversationsRealtime";
import type { EnderecoDaResposta } from "@/hooks/inbox/useEnderecoDaResposta";

const closeMutate = vi.hoisted(() => vi.fn());
const arquivarMutate = vi.hoisted(() => vi.fn());
const startCall = vi.hoisted(() => vi.fn());
const claimMutate = vi.hoisted(() => vi.fn());
const resposta = vi.hoisted(() => ({ endereco: undefined as EnderecoDaResposta | undefined }));
const iaComDonoMutate = vi.hoisted(() => vi.fn());

vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({ user: { id: "u1", support: null } }),
}));
vi.mock("@/hooks/inbox/useClaimConversation", () => ({
  useClaimConversation: () => ({ mutate: claimMutate, isPending: false }),
}));
vi.mock("@/hooks/inbox/useReleaseConversation", () => ({
  useReleaseConversation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/inbox/useCloseConversation", () => ({
  useCloseConversation: () => ({ mutate: closeMutate, isPending: false }),
  useReopenConversation: () => ({ mutate: vi.fn(), isPending: false }),
  useArchiveConversation: () => ({ mutate: arquivarMutate, isPending: false }),
}));
vi.mock("@/hooks/inbox/useResumeAiAttendance", () => ({
  useResumeAiAttendance: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/inbox/usePauseAiAttendance", () => ({
  usePauseAiAttendance: () => ({ mutate: vi.fn(), isPending: false }),
}));
// "IA com o dono" (#3967) usa `useMutation`: sem o mock, exigiria QueryClientProvider.
vi.mock("@/hooks/inbox/useIaComDono", () => ({
  useIaComDono: () => ({ mutate: iaComDonoMutate, isPending: false }),
}));
// Spec 21, etapa 15: o cabeçalho chama os hooks de pessoal em toda
// renderização (antes dos early returns) — sem este mock, o `useMutation` real
// exigiria QueryClientProvider e o teste inteiro caía.
vi.mock("@/hooks/contacts/usePersonalContact", () => ({
  useMarkPersonalContact: () => ({ mutate: vi.fn(), isPending: false }),
  useUnmarkPersonalContact: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/ai/useAutomaticoAtivo", () => ({
  useAutomaticoAtivo: () => ({ data: false }),
}));
vi.mock("@/components/kanban/OwnerBadge", () => ({ OwnerBadge: () => null }));
// O número da resposta (Spec 31, B2) lê react-query; este arquivo não monta
// `QueryClientProvider`. Sem resposta, o aviso "a resposta sai por" não aparece.
vi.mock("@/hooks/inbox/useEnderecoDaResposta", () => ({
  useEnderecoDaResposta: () => ({
    data: resposta.endereco ? { data: resposta.endereco } : undefined,
  }),
}));
// A faixa da carteira (#2591) lê a carteira com react-query; este arquivo mede
// a barra de ações, não a carteira (que tem arquivo próprio).
vi.mock("@/components/inbox/FaixaDaCarteira", () => ({ FaixaDaCarteira: () => null }));
vi.mock("@/components/inbox/ReassignDialog", () => ({ ReassignDialog: () => null }));
vi.mock("@/components/inbox/SnoozeButton", () => ({ SnoozeButton: () => null }));
vi.mock("@/components/inbox/JanelaSelo", () => ({ JanelaSelo: () => null }));
// O atendimento conjunto (#2542) tem arquivo de teste próprio; este arquivo mede
// a barra de ações, e o componente novo lê react-query (exigiria provider).
vi.mock("@/components/inbox/ParticipantesDaConversa", () => ({
  ParticipantesDaConversa: () => null,
  // O diálogo do convite deixou de morar dentro do menu ⋯ (#3003) e passou a
  // ser montado pelo cabeçalho: os dois nomes precisam existir no dublê.
  DialogoDeConvite: () => null,
}));
vi.mock("@/components/inbox/ChannelLogo", () => ({ ChannelLogo: () => null }));
vi.mock("@/hooks/voice/useVoiceSessionStatus", () => ({
  useVoiceSessionStatus: () => ({ data: { configured: true, paired: true } }),
}));
vi.mock("@/components/voice/VoiceCallContext", () => ({
  useVoiceCall: () => ({ call: null, startCall }),
}));

function conversa(unread: number): ConversationWithContact {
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
    unread_count_for_assignee: unread,
    is_group: false,
    group_chat_id: null,
    tags: [],
    metadata: {},
    snooze_until: null,
    contacts: null,
    channel_sessions: null,
  } as unknown as ConversationWithContact;
}

beforeEach(() => {
  resposta.endereco = undefined;
});

describe("ConversationHeader — marcar como lida / não lida (18/12)", () => {
  it("⭐ conversa não lida: o botão marca como LIDA", () => {
    const marcar = vi.fn();
    render(<ConversationHeader conversation={conversa(2)} onMarcarLeitura={marcar} />);
    const botao = screen.getByRole("button", { name: "Marcar como lida" });
    fireEvent.click(botao);
    expect(marcar).toHaveBeenCalledWith("conv-1", false);
  });

  it("⭐ conversa lida: o botão marca como NÃO LIDA", () => {
    const marcar = vi.fn();
    render(<ConversationHeader conversation={conversa(0)} onMarcarLeitura={marcar} />);
    const botao = screen.getByRole("button", { name: "Marcar como não lida" });
    fireEvent.click(botao);
    expect(marcar).toHaveBeenCalledWith("conv-1", true);
  });

  it("enquanto a marcação está em voo, o botão não aceita outro clique", () => {
    render(<ConversationHeader conversation={conversa(1)} onMarcarLeitura={vi.fn()} marcandoLeitura />);
    expect(screen.getByTestId("marcar-leitura")).toBeDisabled();
  });

  it("sem quem marque (telas sem a mutação), o botão não nasce", () => {
    render(<ConversationHeader conversation={conversa(1)} />);
    expect(screen.queryByTestId("marcar-leitura")).toBeNull();
  });
});
