import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type * as ModuloDeAuth from "@/hooks/auth/AuthProvider";

import { GuiaDoColdCall } from "./_guia";

const papel = vi.hoisted(() => ({ atual: "admin" }));
vi.mock("@/hooks/auth/AuthProvider", async (original) => ({
  ...(await original<typeof ModuloDeAuth>()),
  useAuth: () => ({ user: { is_platform_admin: false }, activeOrg: { role: papel.atual } }),
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));
vi.mock("@/hooks/voice/useVoiceSessionStatus", () => ({ useVoiceSessionStatus: () => ({ data: undefined }) }));

it("o administrador abre Conexões pelo passo do canal de voz", () => {
  papel.atual = "admin";
  render(<GuiaDoColdCall aoFechar={vi.fn()} />);
  expect(screen.getByRole("link", { name: "Abrir Conexões" })).toHaveAttribute("href", "/app/connections");
});

it.each(["agent", "manager"])("%s lê o passo e a quem pedir, sem o link", (role) => {
  papel.atual = role;
  render(<GuiaDoColdCall aoFechar={vi.fn()} />);
  expect(screen.getByText(/leia o QR Code/)).toBeVisible();
  expect(screen.getByText("Peça a quem administra para conectar o canal de voz.")).toBeVisible();
  expect(screen.queryByRole("link")).toBeNull();
});
