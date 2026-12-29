import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const pedir = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/useTenantMembers", () => ({ useReenviarAcesso: () => ({ isPending: false, mutate: pedir }) }));

import { ReenviarAcesso } from "./ReenviarAcesso";

beforeEach(() => { pedir.mockReset(); });

it("quem nunca criou a senha: dá para reenviar o e-mail ou copiar o link, que aparece na tela", () => {
  pedir.mockImplementation((_v, o) => o.onSuccess({ data: { access_link: "https://x/auth/confirm?token_hash=abc" } }));
  render(<ReenviarAcesso organizationId="o" userId="u" senhaPendente />);
  fireEvent.click(screen.getByRole("button", { name: "Copiar link de acesso" }));
  expect(pedir).toHaveBeenCalledWith({ userId: "u", via: "link" }, expect.anything());
  expect(screen.getByRole("textbox", { name: "Link de acesso" })).toHaveValue("https://x/auth/confirm?token_hash=abc");
});

it("⭐ quem já tem senha: só a redefinição por e-mail", () => {
  render(<ReenviarAcesso organizationId="o" userId="u" senhaPendente={false} />);
  expect(screen.queryByRole("button", { name: "Copiar link de acesso" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Enviar redefinição de senha" }));
  expect(pedir).toHaveBeenCalledWith({ userId: "u", via: "email" }, expect.anything());
});
