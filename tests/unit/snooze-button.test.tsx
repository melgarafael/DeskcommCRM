import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi, beforeEach } from "vitest";

const postMock = vi.fn();
const deleteMock = vi.fn();
vi.mock("@/lib/api/client", () => ({
  apiClient: {
    post: (...args: unknown[]) => postMock(...args),
    delete: (...args: unknown[]) => deleteMock(...args),
  },
}));

const showApiErrorMock = vi.fn();
vi.mock("@/components/feedback/ApiErrorToast", () => ({
  showApiError: (...args: unknown[]) => showApiErrorMock(...args),
}));

import { SnoozeButton } from "@/components/inbox/SnoozeButton";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

function wrap(ui: React.ReactNode) {
  return <QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>;
}

// Radix DropdownMenuTrigger abre no `pointerdown` (não `click`).
function openTrigger(btn: HTMLElement) {
  fireEvent.pointerDown(btn, { button: 0, ctrlKey: false, pointerId: 1 });
}

beforeEach(() => {
  postMock.mockReset();
  deleteMock.mockReset();
  showApiErrorMock.mockReset();
});

describe("SnoozeButton", () => {
  it("no celular, expande e recolhe no próprio menu e só agenda ao escolher o horário (#7299)", async () => {
    vi.stubGlobal("matchMedia", () => ({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    try {
      postMock.mockResolvedValue({ data: { snooze_until: "2099-01-01T12:00:00Z" } });
      render(wrap(
        <DropdownMenu>
          <DropdownMenuTrigger>Mais ações</DropdownMenuTrigger>
          <DropdownMenuContent>
            <SnoozeButton conversationId="conv-1" snoozeUntil={null} modo="submenu" />
          </DropdownMenuContent>
        </DropdownMenu>,
      ));
      openTrigger(screen.getByRole("button", { name: "Mais ações" }));
      const menu = within(await screen.findByRole("menu"));
      const lembrar = menu.getByRole("menuitem", { name: "Lembrar" });
      fireEvent.click(lembrar);
      expect(lembrar).toHaveAttribute("aria-expanded", "true");
      expect(menu.getByText("Em 24 horas")).toBeVisible();
      fireEvent.click(lembrar);
      expect(menu.queryByText("Em 24 horas")).toBeNull();
      expect(postMock).not.toHaveBeenCalled();
      fireEvent.click(lembrar);
      fireEvent.click(menu.getByText("Em 24 horas"));
      await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
      expect(postMock).toHaveBeenCalledWith("/api/v1/conversations/conv-1/snooze", {
        duration_hours: 24,
      });
      expect(screen.queryByRole("menu")).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("sem lembrete ativo: abre o dropdown e 'Em 3 horas' chama a mutation com duration_hours:3", async () => {
    postMock.mockResolvedValue({ data: { snooze_until: "2026-07-22T12:00:00.000Z" } });

    render(wrap(<SnoozeButton conversationId="conv-1" snoozeUntil={null} />));

    openTrigger(screen.getByRole("button", { name: /lembrar/i }));
    fireEvent.click(await screen.findByText("Em 3 horas"));

    await waitFor(() =>
      expect(postMock).toHaveBeenCalledWith("/api/v1/conversations/conv-1/snooze", {
        duration_hours: 3,
      }),
    );
  });

  it("com lembrete ativo (futuro): mostra estado ativo e 'Cancelar lembrete' chama o DELETE", async () => {
    deleteMock.mockResolvedValue(undefined);
    const futureIso = new Date(Date.now() + 3_600_000).toISOString();

    render(wrap(<SnoozeButton conversationId="conv-1" snoozeUntil={futureIso} />));

    expect(screen.getByRole("button", { name: /lembrete ativo/i })).toBeInTheDocument();
    openTrigger(screen.getByRole("button", { name: /lembrete ativo/i }));
    fireEvent.click(await screen.findByText("Cancelar lembrete"));

    await waitFor(() =>
      expect(deleteMock).toHaveBeenCalledWith("/api/v1/conversations/conv-1/snooze"),
    );
  });

  it("disabled prop desabilita o botão", () => {
    render(wrap(<SnoozeButton conversationId="conv-1" snoozeUntil={null} disabled />));
    expect(screen.getByRole("button", { name: /lembrar/i })).toBeDisabled();
  });

  it("erro na mutation chama showApiError", async () => {
    postMock.mockRejectedValue(new Error("falhou"));

    render(wrap(<SnoozeButton conversationId="conv-1" snoozeUntil={null} />));
    openTrigger(screen.getByRole("button", { name: /lembrar/i }));
    fireEvent.click(await screen.findByText("Em 1 hora"));

    await waitFor(() => expect(showApiErrorMock).toHaveBeenCalled());
  });
});
