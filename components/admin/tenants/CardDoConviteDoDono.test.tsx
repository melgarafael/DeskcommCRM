import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ post: vi.fn(), erro: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiClient: { post: h.post } }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: h.erro }));

import { CardDoConviteDoDono } from "./CardDoConviteDoDono";

const props = { orgId: "org-1", emailInicial: "dono@empresa.test", areasConhecidas: true, aceitaConvite: true, podeEditar: true };
const botao = () => screen.getByRole("button", { name: "Reenviar convite" });
const LINK = "http://localhost/team/accept-invite/abc";

beforeEach(() => vi.clearAllMocks());

describe("CardDoConviteDoDono", () => {
  it("o e-mail não saiu: a tela mostra o link para copiar", async () => {
    h.post.mockResolvedValue({ data: { accept_url: LINK, expires_at: "2026-12-29T10:00:00Z", email_dispatched: false } });
    render(<CardDoConviteDoDono {...props} />);
    fireEvent.click(botao());
    expect(await screen.findByLabelText("Link do convite")).toHaveValue(LINK);
    expect(screen.getByText(/Copie o link e compartilhe/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copiar convite" })).toBeInTheDocument();
    expect(h.post).toHaveBeenCalledWith("/api/v1/admin/tenants/org-1/owner-invite", { email: "dono@empresa.test" });
  });

  it("um reenvio que falha tira da tela o link anterior", async () => {
    h.post.mockResolvedValueOnce({ data: { accept_url: LINK, expires_at: "2026-12-29T10:00:00Z", email_dispatched: true } });
    render(<CardDoConviteDoDono {...props} />);
    fireEvent.click(botao());
    await screen.findByLabelText("Link do convite");
    h.post.mockRejectedValueOnce(new Error("409"));
    fireEvent.click(botao());
    await vi.waitFor(() => expect(h.erro).toHaveBeenCalled());
    expect(screen.queryByLabelText("Link do convite")).toBeNull();
  });

  it("sem escrita, ou sem e-mail registrado, o botão nasce desligado", () => {
    const { rerender } = render(<CardDoConviteDoDono {...props} podeEditar={false} />);
    expect(botao()).toBeDisabled();
    rerender(<CardDoConviteDoDono {...props} key="sem-email" emailInicial={null} />);
    expect(botao()).toBeDisabled();
  });

  it("diz que a interface sai completa quando as áreas da criação não ficaram registradas", () => {
    const { rerender } = render(<CardDoConviteDoDono {...props} />);
    expect(screen.queryByText(/não ficaram registradas/)).toBeNull();
    rerender(<CardDoConviteDoDono {...props} areasConhecidas={false} />);
    expect(screen.getByText(/não ficaram registradas/)).toBeInTheDocument();
  });

  it("empresa que recusaria o aceite: explica e não oferece o botão", () => {
    render(<CardDoConviteDoDono {...props} aceitaConvite={false} />);
    expect(screen.queryByRole("button", { name: "Reenviar convite" })).toBeNull();
    expect(screen.getByText(/Reative a empresa antes de reenviar/)).toBeInTheDocument();
  });
});
