import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  mutate: vi.fn(),
  linhas: [] as Array<{ user_id: string; status: string; pause_reason: string | null }>,
  papel: "agent",
}));

vi.mock("@/hooks/auth/AuthProvider", () => ({
  useUser: () => ({ id: "eu", support: null }),
  useActiveOrg: () => ({ orgId: "org", role: h.papel }),
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/team/useAttendants", () => ({
  useAttendants: () => ({ data: { data: h.linhas } }),
  useDefinirMeuStatus: () => ({ mutate: h.mutate, isPending: false }),
}));

import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

import { DialogoDeAusencia, ItensDeStatus } from "./StatusDoAtendente";

function Menu({ onAusente = vi.fn() }: { onAusente?: () => void }) {
  return (
    <DropdownMenu defaultOpen>
      <DropdownMenuTrigger>abrir</DropdownMenuTrigger>
      <DropdownMenuContent>
        <ItensDeStatus onAusente={onAusente} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

describe("status do atendente no menu", () => {
  beforeEach(() => {
    h.mutate.mockReset();
    h.linhas = [{ user_id: "eu", status: "offline", pause_reason: null }];
    h.papel = "agent";
  });

  it("Online liga o plantão pela mutação, para a própria pessoa", async () => {
    render(<Menu />);
    await userEvent.click(screen.getByTestId("status-online"));
    expect(h.mutate).toHaveBeenCalledWith({ userId: "eu", status: "online" });
  });

  it("Ausente não grava direto: abre o diálogo do motivo", async () => {
    const onAusente = vi.fn();
    render(<Menu onAusente={onAusente} />);
    await userEvent.click(screen.getByTestId("status-away"));
    expect(onAusente).toHaveBeenCalled();
    expect(h.mutate).not.toHaveBeenCalled();
  });

  it("mostra o motivo atual de quem está ausente", () => {
    h.linhas = [{ user_id: "eu", status: "away", pause_reason: "Almoço" }];
    render(<Menu />);
    expect(screen.getByText(/Meu status · Almoço/)).toBeTruthy();
  });

  it("viewer não vê status (o roster e a rota são de quem atende)", () => {
    h.papel = "viewer";
    render(<Menu />);
    expect(screen.queryByTestId("status-online")).toBeNull();
  });
});

describe("diálogo de ausência", () => {
  beforeEach(() => {
    h.mutate.mockReset();
    h.linhas = [{ user_id: "eu", status: "online", pause_reason: null }];
    h.papel = "agent";
  });

  it("a sugestão grava ausente com aquele motivo em um clique", async () => {
    render(<DialogoDeAusencia open onOpenChange={vi.fn()} />);
    await userEvent.click(screen.getByTestId("motivo-Almoço"));
    expect(h.mutate).toHaveBeenCalledWith(
      { userId: "eu", status: "away", motivo: "Almoço" },
      expect.anything(),
    );
  });

  it("motivo livre só confirma com texto", async () => {
    render(<DialogoDeAusencia open onOpenChange={vi.fn()} />);
    const botao = screen.getByTestId("confirmar-ausencia") as HTMLButtonElement;
    expect(botao.disabled).toBe(true);
    await userEvent.type(screen.getByLabelText("Outro motivo"), "Consulta");
    await userEvent.click(botao);
    expect(h.mutate).toHaveBeenCalledWith(
      { userId: "eu", status: "away", motivo: "Consulta" },
      expect.anything(),
    );
  });
});
