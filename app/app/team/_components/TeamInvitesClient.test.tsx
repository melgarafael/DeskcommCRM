import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TeamInvitesClient } from "./TeamInvitesClient";

const convites = Array.from({ length: 25 }, (_, i) => ({
  id: `convite-${i}`,
  email: `pessoa${String(24 - i).padStart(2, "0")}@example.com`,
  role: "agent",
  interface_settings: {},
  status: "aceito",
  email_dispatched: true,
  last_sent_at: "2026-12-01T00:00:00Z",
  resend_count: 0,
  expires_at: "2026-12-30T00:00:00Z",
  inviter_name: null,
  accept_url: null,
}));
vi.mock("@/hooks/team/useTeamInvites", () => ({
  useTeamInvites: () => ({ data: { data: convites } }),
}));
vi.mock("@/hooks/team/useResendInvite", () => ({ useResendInvite: () => ({ isPending: false }) }));
vi.mock("@/hooks/team/useRevokeInvite", () => ({ useRevokeInvite: () => ({ isPending: false }) }));

describe("tabela de convites", () => {
  it("ordena todos os convites antes de dividi-los em páginas", async () => {
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <TeamInvitesClient canManage={false} />
      </QueryClientProvider>,
    );
    expect(screen.getByText("pessoa24@example.com")).toBeInTheDocument();
    expect(screen.queryByText("pessoa00@example.com")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /E-mail/ }));
    expect(screen.getByText("pessoa00@example.com")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Próxima página" }));
    expect(screen.getByText("pessoa24@example.com")).toBeInTheDocument();
  });
});
