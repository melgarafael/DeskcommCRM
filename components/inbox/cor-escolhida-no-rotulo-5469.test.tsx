/**
 * A COR ESCOLHIDA NA TELA — os quatro lugares da issue #5469.
 *
 * ─── Por que um arquivo novo, e não mais um caso no `canal-com-cor-5469` ────
 *
 * Aquele arquivo prova a cor DERIVADA do id (#5500). Este prova a cor
 * ESCOLHIDA na tela de Conexões e, principalmente, que ela vence a derivada nos
 * quatro lugares que a issue nomeia: o cartão da Inbox, o cabeçalho da conversa,
 * o filtro "Todos os números" e o card do funil. Um caso a mais no arquivo
 * antigo passaria pelo mesmo mapa e não diria QUAL superfície ficou sem cor.
 *
 * ─── O que a sabotagem derruba ─────────────────────────────────────────────
 *
 * Se `CoresDosCanaisProvider` voltar a ignorar `label_color`, os quatro casos
 * caem juntos, cada um nomeando a superfície e a cor esperada. Se só o card
 * parar de ler o provider, só o caso do card cai — é a granularidade que se
 * quer de uma prova por superfície.
 *
 * ─── A regra "só com mais de um número" continua valendo ──────────────────
 *
 * O último caso monta a lista com UM número só: nada de rótulo no card do
 * funil. Escolher cor não muda essa regra — escolher é sobre qual tom, não
 * sobre quando o rótulo aparece.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const canais = vi.hoisted(() => ({ lista: [] as Array<Record<string, unknown>> }));

vi.mock("@/hooks/channels/useChannelSessions", () => ({
  useChannelSessions: () => ({ data: canais.lista, isLoading: false, isError: false }),
  channelLabel: (c: { display_name?: string | null; phone_number?: string | null }) =>
    c.display_name || c.phone_number || "Número sem nome",
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("@/hooks/i18n/useLocaleDeData", async () => {
  const { ptBR } = await import("date-fns/locale");
  return { useLocaleDeData: () => ptBR };
});
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({ user: { id: "u1", support: null }, activeOrg: null }),
  usePermission: () => true,
  useUser: () => ({ id: "u1" }),
  useActiveOrg: () => ({ orgId: "org-1", currency: "BRL", role: "admin" }),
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
vi.mock("@/hooks/ai/useAutomaticoAtivo", () => ({ useAutomaticoAtivo: () => ({ data: false }) }));
vi.mock("@/components/kanban/OwnerBadge", () => ({ OwnerBadge: () => null }));
vi.mock("@/hooks/inbox/useEnderecoDaResposta", () => ({
  useEnderecoDaResposta: () => ({ data: undefined }),
}));
vi.mock("@/components/inbox/FaixaDaCarteira", () => ({ FaixaDaCarteira: () => null }));
vi.mock("@/components/inbox/ReassignDialog", () => ({ ReassignDialog: () => null }));
vi.mock("@/components/inbox/SnoozeButton", () => ({ SnoozeButton: () => null }));
vi.mock("@/components/inbox/JanelaSelo", () => ({ JanelaSelo: () => null }));
vi.mock("@/components/inbox/ParticipantesDaConversa", () => ({
  ParticipantesDaConversa: () => null,
  DialogoDeConvite: () => null,
}));
vi.mock("@/components/inbox/ChannelLogo", () => ({ ChannelLogo: () => null }));
vi.mock("@/hooks/voice/useVoiceSessionStatus", () => ({
  useVoiceSessionStatus: () => ({ data: { configured: false, paired: false } }),
}));
vi.mock("@/components/voice/VoiceCallContext", () => ({
  useVoiceCall: () => ({ call: null, startCall: vi.fn() }),
}));

import { ConversationHeader } from "./ConversationHeader";
import { ConversationListItem } from "./ConversationListItem";
import { PontoDoCanal } from "@/components/channels/RotuloDoCanal";
import { ConversaSlot } from "@/components/kanban/ConversaSlot";
import { CoresDosCanaisProvider } from "@/hooks/channels/useCoresDosCanais";

import { conversaDeExemplo } from "./__fixtures__/conversa";

const ID_A = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const ID_B = "16fd2706-8baf-433b-82eb-8c7fada847da";

/** A cor que a tela de Conexões gravou para cada número. */
const COR_DE_A = "#cf3716";
const COR_DE_B = "#0091ff";

function canal(id: string, nome: string, cor: string | null) {
  return {
    ...conversaDeExemplo.conversation.channel_sessions!,
    id,
    display_name: nome,
    phone_number: null,
    label_color: cor,
  };
}

function conversaPor(canalId: string, nome: string) {
  return {
    ...conversaDeExemplo.conversation,
    channel_session_id: canalId,
    channel_sessions: {
      ...conversaDeExemplo.conversation.channel_sessions!,
      display_name: nome,
      phone_number: null,
    },
  } as typeof conversaDeExemplo.conversation;
}

const A = conversaPor(ID_A, "Comercial");
const B = conversaPor(ID_B, "Corretora");

function comOsDois(no: React.ReactNode, cores: Record<string, string | null> = {
  [ID_A]: COR_DE_A,
  [ID_B]: COR_DE_B,
}) {
  canais.lista = [
    canal(ID_A, "Comercial", cores[ID_A] ?? null),
    canal(ID_B, "Corretora", cores[ID_B] ?? null),
  ];
  return <CoresDosCanaisProvider>{no}</CoresDosCanaisProvider>;
}

describe("cor escolhida no rótulo do canal (#5469)", () => {
  it("o cartão da Inbox usa a cor escolhida para o número", () => {
    render(
      comOsDois(
        <ConversationListItem conversation={A} {...conversaDeExemplo.props} mostrarCanal />,
      ),
    );

    expect(screen.getByTestId("canal-da-conversa-linha")).toHaveAttribute(
      "data-cor-do-canal",
      COR_DE_A,
    );
  });

  it("o cabeçalho da conversa usa a MESMA cor escolhida", () => {
    render(comOsDois(<ConversationHeader conversation={A} />));

    expect(screen.getByTestId("canal-da-conversa")).toHaveAttribute(
      "data-cor-do-canal",
      COR_DE_A,
    );
  });

  it("o filtro \"Todos os números\" pinta o ponto com a cor escolhida", () => {
    canais.lista = [canal(ID_A, "Comercial", COR_DE_A)];
    const { container } = render(
      <CoresDosCanaisProvider>
        <PontoDoCanal canalId={ID_A} />
      </CoresDosCanaisProvider>,
    );

    const ponto = container.querySelector("[data-cor-do-canal]");
    expect(ponto, "o ponto do seletor deveria estar pintado").toBeTruthy();
    expect(ponto).toHaveAttribute("data-cor-do-canal", COR_DE_A);
  });

  it("o card do funil usa a cor escolhida, com o nome do número à vista", () => {
    const conversa = {
      id: "conv-1",
      channel_session_id: ID_A,
      preview: "bom dia",
      last_message_at: "2026-09-08T12:00:00.000Z",
      unread: 0,
    };
    render(
      comOsDois(
        <ConversaSlot conversa={conversa as unknown as Parameters<typeof ConversaSlot>[0]["conversa"]} />,
      ),
    );

    const rotulo = screen.getByTestId("canal-do-card");
    expect(rotulo).toHaveAttribute("data-cor-do-canal", COR_DE_A);
    expect(rotulo).toHaveTextContent("Comercial");
  });

  it("dois números escolhidos saem em duas cores diferentes, não no tom derivado", () => {
    canais.lista = [canal(ID_A, "Comercial", COR_DE_A), canal(ID_B, "Corretora", COR_DE_B)];
    render(
      <CoresDosCanaisProvider>
        <ConversationListItem conversation={A} {...conversaDeExemplo.props} mostrarCanal />
        <ConversationListItem conversation={B} {...conversaDeExemplo.props} mostrarCanal />
      </CoresDosCanaisProvider>,
    );

    const [rotuloA, rotuloB] = screen.getAllByTestId("canal-da-conversa-linha");
    expect(rotuloA).toHaveAttribute("data-cor-do-canal", COR_DE_A);
    expect(rotuloB).toHaveAttribute("data-cor-do-canal", COR_DE_B);
  });

  it("número sem escolha continua com a cor derivada de hoje", () => {
    canais.lista = [canal(ID_A, "Comercial", null), canal(ID_B, "Corretora", null)];
    render(
      <CoresDosCanaisProvider>
        <ConversationListItem conversation={A} {...conversaDeExemplo.props} mostrarCanal />
      </CoresDosCanaisProvider>,
    );

    const cor = screen.getByTestId("canal-da-conversa-linha").getAttribute("data-cor-do-canal");
    expect(cor, "sem escolha, o rótulo não pode ficar cinza: a cor derivada da #5500 continua").toBeTruthy();
  });

  it("com um número só, escolher cor não faz o rótulo do card aparecer", () => {
    canais.lista = [canal(ID_A, "Comercial", COR_DE_A)];
    const conversa = {
      id: "conv-1",
      channel_session_id: ID_A,
      preview: "bom dia",
      last_message_at: "2026-09-08T12:00:00.000Z",
      unread: 0,
    };
    render(
      <CoresDosCanaisProvider>
        <ConversaSlot conversa={conversa as unknown as Parameters<typeof ConversaSlot>[0]["conversa"]} />
      </CoresDosCanaisProvider>,
    );

    expect(screen.queryByTestId("canal-do-card")).not.toBeInTheDocument();
  });
});
