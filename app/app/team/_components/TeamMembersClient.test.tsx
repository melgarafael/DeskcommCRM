/**
 * G2-02 — seletor de papel por membro na página de team.
 *
 * Cobre: seleção dispara PATCH /api/v1/team/[user_id]; estado otimista
 * (role muda na UI antes da resposta) com rollback + toast em erro;
 * seletor ausente para não-admin (canManage=false).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { ApiError } from "@/lib/api/types";
import type { TeamMember } from "@/hooks/team/useTeamMembers";

vi.mock("@/lib/api/client", () => ({
  apiClient: {
    get: vi.fn(),
    post: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  },
}));
vi.mock("sonner", () => ({
  toast: { error: vi.fn(), warning: vi.fn(), info: vi.fn(), success: vi.fn() },
}));

import { apiClient } from "@/lib/api/client";
import { toast } from "sonner";
import { TeamMembersClient } from "./TeamMembersClient";

// Polyfills que o Radix Select exige e o jsdom não tem.
window.HTMLElement.prototype.scrollIntoView = vi.fn();
window.HTMLElement.prototype.hasPointerCapture = vi.fn(() => false);
window.HTMLElement.prototype.setPointerCapture = vi.fn();
window.HTMLElement.prototype.releasePointerCapture = vi.fn();
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const ADMIN_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const AGENT_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function members(): TeamMember[] {
  return [
    {
      user_id: ADMIN_ID,
      role: "admin",
      invited_at: null,
      accepted_at: "2026-01-01T00:00:00Z",
      revoked_at: null,
      created_at: "2026-01-01T00:00:00Z",
      email: "admin@example.com",
      full_name: "Admin",
      last_sign_in_at: null,
    },
    {
      user_id: AGENT_ID,
      role: "agent",
      invited_at: null,
      accepted_at: "2026-01-02T00:00:00Z",
      revoked_at: null,
      created_at: "2026-01-02T00:00:00Z",
      email: "agente@example.com",
      full_name: "Agente",
      last_sign_in_at: null,
    },
  ];
}

function renderClient(props: Partial<{ canManage: boolean }> = {}) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <TeamMembersClient currentUserId={ADMIN_ID} canManage={props.canManage ?? true} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(apiClient.get).mockResolvedValue({ data: members() });
});

describe("TeamMembersClient — login trancado (issue #4743)", () => {
  const comTrancado = () =>
    members().map((m) => (m.user_id === AGENT_ID ? { ...m, login_locked: true, login_unlockable: true } : m));

  it("admin vê o selo e destranca a pessoa certa", async () => {
    vi.mocked(apiClient.get).mockResolvedValue({ data: comTrancado() });
    vi.mocked(apiClient.post).mockResolvedValue({ data: { unlocked: true } });
    renderClient();

    await userEvent.click(await screen.findByRole("button", { name: "Destrancar login de Agente" }));

    await waitFor(() =>
      expect(apiClient.post).toHaveBeenCalledWith(`/api/v1/team/${AGENT_ID}/unlock`, {}),
    );
    expect(screen.getAllByRole("button", { name: /Destrancar login de/ })).toHaveLength(1);
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
  });

  it("conta que vale fora da empresa: selo sem botão, e a tela diz quem destranca", async () => {
    vi.mocked(apiClient.get).mockResolvedValue({ data: comTrancado().map((m) => ({ ...m, login_unlockable: false })) });
    renderClient();

    expect(await screen.findByText("Login trancado")).toBeInTheDocument();
    expect(screen.getByText(/Quem destranca é o administrador da instalação/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Destrancar/ })).not.toBeInTheDocument();
  });

  it("quem não administra vê o selo e não vê o botão", async () => {
    vi.mocked(apiClient.get).mockResolvedValue({ data: comTrancado() });
    renderClient({ canManage: false });

    expect(await screen.findByText("Login trancado")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Destrancar/ })).not.toBeInTheDocument();
  });

  it("sem conta trancada, nem selo nem botão", async () => {
    renderClient();
    await screen.findByText("Agente");
    expect(screen.queryByText("Login trancado")).not.toBeInTheDocument();
  });
});

describe("TeamMembersClient — seletor de papel (G2-02)", () => {
  it("não-admin não vê seletor de papel (só badge)", async () => {
    const rows = members();
    rows[1]!.interface_settings = { preset: "completa", destinos: ["/app/tasks"] };
    vi.mocked(apiClient.get).mockResolvedValue({ data: rows });
    renderClient({ canManage: false });
    expect(await screen.findByText("agente@example.com")).toBeInTheDocument();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(screen.getByText("Atendente")).toBeInTheDocument();
    expect(screen.getByText("Personalizada")).toBeInTheDocument();
  });

  it("admin seleciona novo papel → PATCH /api/v1/team/[user_id] com estado otimista", async () => {
    let resolvePatch!: (v: unknown) => void;
    vi.mocked(apiClient.patch).mockImplementation(
      () => new Promise((resolve) => (resolvePatch = resolve)),
    );

    const user = userEvent.setup();
    renderClient();

    const trigger = await screen.findByRole("combobox", { name: /Papel de Agente/i });
    expect(trigger).toHaveTextContent("Atendente");
    await user.click(trigger);
    await user.click(await screen.findByRole("option", { name: "Gerente" }));

    // Otimista: UI já mostra o novo papel ANTES da resposta do PATCH.
    await waitFor(() => expect(trigger).toHaveTextContent("Gerente"));
    expect(apiClient.patch).toHaveBeenCalledWith(`/api/v1/team/${AGENT_ID}`, {
      role: "manager",
    });

    resolvePatch({ data: { user_id: AGENT_ID, role: "manager" } });
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Papel atualizado."));
  });

  it("erro no PATCH → rollback do papel e toast de erro", async () => {
    vi.mocked(apiClient.patch).mockRejectedValue(
      new ApiError(
        409,
        "state_conflict",
        undefined,
        "req-1",
        "Não é possível rebaixar o último admin do tenant.",
      ),
    );

    const user = userEvent.setup();
    renderClient();

    const trigger = await screen.findByRole("combobox", { name: /Papel de Agente/i });
    await user.click(trigger);
    await user.click(await screen.findByRole("option", { name: "Somente leitura" }));

    // Rollback: volta ao papel original após o erro.
    await waitFor(() => expect(trigger).toHaveTextContent("Atendente"));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(toast.success).not.toHaveBeenCalled();
  });
});

describe("TeamMembersClient — revogar acesso", () => {
  it("o diálogo diz o que acontece com os contatos pessoais de quem sai", async () => {
    const user = userEvent.setup();
    renderClient();
    await user.click(await screen.findByRole("button", { name: "Ações" }));
    await user.click(await screen.findByRole("menuitem", { name: "Revogar acesso" }));
    expect(await screen.findByRole("dialog")).toHaveTextContent(
      "Os contatos pessoais dessa pessoa ficam sem dono: gerente e administrador poderão desmarcá-los, e as conversas voltam a aparecer para a equipe.",
    );
  });
});

/**
 * No celular a tabela vira cartão só por classes `max-md:` (ADR-0006, F4). O
 * jsdom não aplica media query: o que se mede aqui é o contrato das classes, e
 * a geometria a 390px fica com `tests/e2e/equipe-no-celular.spec.ts`.
 */
describe("TeamMembersClient — cartão no celular", () => {
  it("o cabeçalho some abaixo de md e Última atividade leva o rótulo no atributo", async () => {
    vi.mocked(apiClient.get).mockResolvedValue({
      data: members().map((m) => ({ ...m, last_sign_in_at: "2026-10-20T12:00:00Z" })),
    });
    const { container } = renderClient();
    await screen.findByText("agente@example.com");

    expect(container.querySelector("thead")).toHaveClass("max-md:hidden");
    const comRotulo = container.querySelectorAll('td[data-rotulo="Última atividade"]');
    expect(comRotulo).toHaveLength(2);
    expect(comRotulo[0]).toHaveClass("max-md:before:content-[attr(data-rotulo)]");
  });
});

describe("TeamMembersClient — paginação", () => {
  it("mostra páginas e ordena os membros antes de paginar", async () => {
    const base = members()[0]!;
    const muitos = Array.from({ length: 25 }, (_, i) => ({
      ...base,
      user_id: `membro-${i}`,
      full_name: `Pessoa ${String(24 - i).padStart(2, "0")}`,
      email: null,
    }));
    vi.mocked(apiClient.get).mockResolvedValue({ data: muitos });
    const user = userEvent.setup();
    renderClient({ canManage: false });
    expect(await screen.findByText("Pessoa 24")).toBeInTheDocument();
    expect(screen.queryByText("Pessoa 00")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Membro ↕" }));
    expect(screen.getByText("Pessoa 00")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Próxima página" }));
    expect(screen.getByText("Pessoa 24")).toBeInTheDocument();
  });
});
