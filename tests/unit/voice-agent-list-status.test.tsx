import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import { unpauseAgentAction } from "@/app/app/ai/agents/_actions";
import { AgentsList } from "@/app/app/ai/agents/_components/AgentsList";
import { deriveAgentStatus } from "@/app/app/ai/agents/_components/AgentStatusBadge";
import type { AgentRow } from "@/hooks/ai/useAgent";
import { createAdminClient } from "@/lib/supabase/admin";

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/auth/server", () => ({
  mfaEmDivida: async () => false,
  loadAuthUser: async () => ({ id: "user" }),
  resolveActiveOrg: async () => ({ orgId: "org", role: "admin" }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/hooks/ai/useAgents", () => ({
  useAgentsList: ({ initialData }: { initialData: AgentRow[] }) => ({ data: initialData }),
  useRecarregarListaDeAgentes: () => vi.fn(),
}));

const voice: AgentRow = {
  id: "11111111-1111-4111-8111-111111111111", organization_id: "org",
  name: "Reception", description: null, model: "voice", system_prompt: "",
  channel: "voice", is_active: true, is_default: false, published_version_id: null,
  paused_at: null, archived_at: null, config: {}, guardrails: null,
  active_kb_version_id: null, created_at: "", updated_at: "",
};
const paused = { ...voice, paused_at: "2026-12-01T10:00:00Z" };

function database(row: AgentRow) {
  const update = vi.fn().mockReturnThis();
  const query = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    maybeSingle: async () => ({ data: row }),
    update,
  };
  vi.mocked(createAdminClient).mockReturnValue({ from: () => query } as never);
  return query;
}

it("shows versionless voice agents in the matching status filter", async () => {
  const user = userEvent.setup({ delay: null });
  // Radix scrolls the selected option into view. jsdom has no layout engine.
  HTMLElement.prototype.scrollIntoView ??= vi.fn();
  const agents = [voice, { ...paused, id: "other", name: "Support" }];
  render(<AgentsList initialData={agents} canWrite={false} />);
  expect(screen.getByLabelText("status: Publicado")).toBeInTheDocument();
  expect(screen.getByLabelText("status: Pausado")).toBeInTheDocument();
  const filters = [
    ["Publicado", "Reception", "Support"],
    ["Pausado", "Support", "Reception"],
  ] as const;
  for (const [filter, shown, hidden] of filters) {
    await user.click(screen.getByRole("combobox", { name: "Filtrar por status" }));
    await user.click(await screen.findByRole("option", { name: filter }));
    expect(screen.getByText(shown)).toBeInTheDocument();
    expect(screen.queryByText(hidden)).toBeNull();
  }
});

it("does not advertise inactive or archived voice agents as published", () => {
  expect(deriveAgentStatus({ ...voice, is_active: false, published_version_id: "old" })).toBe("draft");
  expect(deriveAgentStatus({ ...paused, archived_at: "2026-12-02" })).toBe("archived");
});

it("pauses and resumes an active voice agent through the menu without publishing a version", async () => {
  const user = userEvent.setup({ delay: null });
  const db = database(voice);
  const view = render(<AgentsList initialData={[voice]} canWrite />);
  await user.click(screen.getByRole("button", { name: "Menu de ações" }));
  await user.click(await screen.findByRole("menuitem", { name: "Pausar" }));
  await waitFor(() => expect(db.update).toHaveBeenCalledWith(expect.objectContaining({ paused_at: expect.any(String) })));

  const next = database(paused);
  view.rerender(<AgentsList initialData={[paused]} canWrite />);
  await user.click(screen.getByRole("button", { name: "Menu de ações" }));
  await user.click(await screen.findByRole("menuitem", { name: "Despausar" }));
  await waitFor(() => expect(next.update).toHaveBeenCalledWith({ paused_at: null, updated_at: expect.any(String) }));
  expect(next.select).toHaveBeenCalledWith(expect.stringContaining("channel"));
});

it("does not offer to resume a disabled voice registration", async () => {
  const user = userEvent.setup({ delay: null });
  render(<AgentsList initialData={[{ ...voice, is_active: false }]} canWrite />);
  await user.click(screen.getByRole("button", { name: "Menu de ações" }));
  expect(await screen.findByRole("menuitem", { name: "Despausar" })).toHaveAttribute("aria-disabled", "true");
});

it("keeps the publication requirement for messaging and never activates inactive or archived voice agents", async () => {
  const blocked: AgentRow[] = [
    { ...paused, channel: "whatsapp" },
    { ...paused, is_active: false },
    { ...paused, archived_at: "2026-12-02" },
  ];
  for (const row of blocked) {
    const db = database(row);
    const result = await unpauseAgentAction(row.id);
    expect(result.ok).toBe(false);
    if (row.channel === "whatsapp") expect(result).toMatchObject({ error: "publish_required" });
    expect(db.update).not.toHaveBeenCalled();
  }
});
