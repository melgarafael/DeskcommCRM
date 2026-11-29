/**
 * O SETOR ACOMPANHA A TRANSFERÊNCIA — o aviso na lista de atendentes.
 * Quem está em outros setores, e não no da conversa, aparece com "muda de setor".
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

const { moverParaFila, liberar } = { moverParaFila: vi.fn(), liberar: vi.fn() };

const membros = [
  { user_id: "u-mesmo", role: "agent", full_name: "Ana Mesmo Setor", email: null },
  { user_id: "u-outro", role: "agent", full_name: "Bia Outro Setor", email: null },
  { user_id: "u-sem", role: "agent", full_name: "Caio Sem Setor", email: null },
];
const equipe = [
  { user_id: "u-mesmo", status: "online", pause_reason: null, sector_ids: ["setor-secretaria"] },
  { user_id: "u-outro", status: "online", pause_reason: null, sector_ids: ["setor-pedagogia"] },
  { user_id: "u-sem", status: "online", pause_reason: null, sector_ids: [] },
];
vi.mock("@/hooks/team/useAttendants", () => ({ useAttendants: () => ({ data: { data: equipe } }) }));

const setores = [
  { id: "setor-secretaria", name: "Secretaria", description: null, created_at: "", updated_at: "", member_count: 5, color: "#10c423", schedule: {} },
  { id: "setor-pedagogia", name: "Pedagogia", description: null, created_at: "", updated_at: "", member_count: 4, color: "#ecaeea", schedule: {} },
];

vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({
    user: { id: "eu-mesmo-0000", is_platform_admin: false },
    activeOrg: { role: "agent", modulos_ligados: ["setores"] },
  }),
  usePaisDaOrgAtiva: () => null,
}));
vi.mock("@/hooks/inbox/useAssignableMembers", () => ({
  useAssignableMembers: () => ({ data: membros, isLoading: false }),
}));
vi.mock("@/hooks/inbox/useTransferConversation", () => ({
  useTransferConversation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/inbox/useContinuarPorOutroNumero", () => ({
  useContinuarPorOutroNumero: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/inbox/usePreviaDaTransferencia", () => ({
  usePreviaDaTransferencia: () => ({ data: null, isSuccess: false }),
}));
vi.mock("@/hooks/channels/useChannelSessions", () => ({
  useChannelSessions: () => ({ data: [] }),
  channelLabel: () => "canal",
}));
vi.mock("@/hooks/team/useSectors", () => ({
  useSectors: () => ({ data: { data: setores } }),
}));
vi.mock("@/hooks/inbox/useDefinirFilaDaConversa", () => ({
  useDefinirFilaDaConversa: () => ({ mutateAsync: moverParaFila, isPending: false }),
}));
vi.mock("@/hooks/inbox/useReleaseConversation", () => ({
  useReleaseConversation: () => ({ mutateAsync: liberar, isPending: false }),
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));

// O Radix (Dialog e Select) exige recursos que o jsdom não tem.
window.HTMLElement.prototype.scrollIntoView = vi.fn();
window.HTMLElement.prototype.hasPointerCapture = vi.fn(() => false);
window.HTMLElement.prototype.setPointerCapture = vi.fn();
window.HTMLElement.prototype.releasePointerCapture = vi.fn();

import { ReassignDialog } from "@/components/inbox/ReassignDialog";

describe("o setor acompanha a transferência — aviso na lista", () => {
  it("marca só quem está em outro setor", async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ReassignDialog conversationId="conv-1" open onOpenChange={() => {}} filaAtual="setor-secretaria" />
      </QueryClientProvider>,
    );
    fireEvent.click(document.getElementById("reassign-target") as HTMLElement);
    await screen.findByRole("listbox");
    expect(screen.queryByTestId("muda-de-setor-u-outro")).not.toBeNull();
    expect(screen.queryByTestId("muda-de-setor-u-mesmo")).toBeNull();
    expect(screen.queryByTestId("muda-de-setor-u-sem")).toBeNull();
  });
});
