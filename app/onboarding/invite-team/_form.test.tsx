import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ convidar: vi.fn(), exigir: vi.fn(), erro: vi.fn() }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (value: string) => value }));
vi.mock("@/app/actions/onboarding/sendOnboardingInvites", () => ({ sendOnboardingInvites: h.convidar }));
vi.mock("@/app/actions/auth/politicaDeMfa", () => ({ definirExigenciaDeMfa: h.exigir }));
vi.mock("sonner", () => ({ toast: { error: h.erro, warning: vi.fn(), success: vi.fn() } }));

import { InviteTeamForm } from "./_form";

const caixa = () =>
  screen.getByRole("checkbox", { name: "Exigir a verificação em duas etapas dos administradores?" }) as HTMLInputElement;
const clicar = (nome: string) =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name: nome }));
  });

beforeEach(() => {
  vi.clearAllMocks();
  h.exigir.mockResolvedValue({ ok: true });
  h.convidar.mockResolvedValue({ ok: true, sent: 1, failed: 0 });
});

describe("exigir o segundo fator dos administradores, no passo da equipe", () => {
  it("vem desmarcada, e quem não marca não muda regra nenhuma", async () => {
    render(<InviteTeamForm />);
    expect(caixa().checked).toBe(false);
    await clicar("Pular por enquanto");
    expect(h.exigir).not.toHaveBeenCalled();
    expect(h.convidar).toHaveBeenCalledWith({ invitations: [], skip: true });
  });

  it("marcada, vale com 7 dias de carência mesmo pulando os convites", async () => {
    render(<InviteTeamForm />);
    fireEvent.click(caixa());
    await clicar("Pular por enquanto");
    expect(h.exigir).toHaveBeenCalledWith({ minRole: "admin", graceDays: 7 });
    expect(h.convidar).toHaveBeenCalledTimes(1);
  });

  it("marcada, vale também ao enviar os convites, e o reenvio não regrava a regra", async () => {
    render(<InviteTeamForm />);
    fireEvent.click(caixa());
    fireEvent.change(screen.getByLabelText("E-mail de quem vai trabalhar com ele"), {
      target: { value: "ana@exemplo.com" },
    });
    await clicar("Enviar convites");
    await clicar("Enviar convites");
    expect(h.exigir).toHaveBeenCalledTimes(1);
    expect(h.convidar).toHaveBeenCalledTimes(2);
  });

  it("a regra que não salvou segura o passo e diz por quê", async () => {
    h.exigir.mockResolvedValue({ ok: false, erro: "Não consegui salvar essa mudança agora." });
    render(<InviteTeamForm />);
    fireEvent.click(caixa());
    await clicar("Pular por enquanto");
    expect(h.erro).toHaveBeenCalledWith("Não consegui salvar essa mudança agora.");
    expect(h.convidar).not.toHaveBeenCalled();
  });

  it("empresa que já exige abre marcada, e desmarcar volta a não exigir", async () => {
    render(<InviteTeamForm exigeSegundoFator />);
    expect(caixa().checked).toBe(true);
    fireEvent.click(caixa());
    await clicar("Pular por enquanto");
    expect(h.exigir).toHaveBeenCalledWith({ minRole: "none", graceDays: 0 });
  });
});
