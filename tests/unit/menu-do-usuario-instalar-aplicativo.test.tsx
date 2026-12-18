/**
 * O ITEM "INSTALAR O APLICATIVO" DO MENU DO USUÁRIO (ADR-0006, F5).
 *
 * Aparece só quando há uma ação direta (o navegador ofereceu a instalação, ou é
 * iPhone) e cada modo faz a sua coisa: abrir o diálogo do navegador ou levar à
 * tela com o passo a passo.
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const estado = vi.hoisted(() => ({
  push: vi.fn(),
  signOut: vi.fn(),
  pedirInstalacao: vi.fn(async () => undefined),
  convite: null as "pedido" | "passos" | null,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: estado.push, replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
}));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useUser: () => ({
    full_name: "Ana",
    email: "ana@deskcomm.test",
    avatar_url: null,
    is_platform_admin: false,
  }),
  useAuth: () => ({ signOut: estado.signOut }),
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("@/components/theme/theme-toggle", () => ({ ThemeToggle: () => null }));
vi.mock("@/components/shell/SeletorDeIdioma", () => ({ SeletorDeIdioma: () => null }));
vi.mock("@/lib/pwa/convite-de-instalacao", () => ({
  useConviteDeInstalacao: () => estado.convite,
}));
vi.mock("@/lib/pwa/pedido-de-instalacao", () => ({ pedirInstalacao: estado.pedirInstalacao }));

import { UserMenu } from "@/components/shell/UserMenu";

async function abrirOMenu() {
  const user = userEvent.setup();
  render(<UserMenu />);
  await user.click(screen.getByRole("button", { name: /menu do usuário/i }));
  return user;
}

beforeEach(() => {
  estado.push.mockClear();
  estado.pedirInstalacao.mockClear();
  estado.convite = null;
});

describe("item Instalar o aplicativo no menu do usuário", () => {
  it("sem convite, o item não existe", async () => {
    await abrirOMenu();
    expect(await screen.findByText("Sair")).toBeInTheDocument();
    expect(screen.queryByTestId("instalar-aplicativo-no-menu")).toBeNull();
  });

  it("com o pedido do navegador, o clique abre o diálogo dele e não navega", async () => {
    estado.convite = "pedido";
    const user = await abrirOMenu();
    await user.click(await screen.findByTestId("instalar-aplicativo-no-menu"));
    expect(estado.pedirInstalacao).toHaveBeenCalledTimes(1);
    expect(estado.push).not.toHaveBeenCalled();
  });

  it("pedido que o navegador recusa (prompt rejeitado): sem erro solto e sem navegar", async () => {
    estado.convite = "pedido";
    estado.pedirInstalacao.mockRejectedValueOnce(new Error("InvalidStateError"));
    const user = await abrirOMenu();
    await user.click(await screen.findByTestId("instalar-aplicativo-no-menu"));
    expect(estado.pedirInstalacao).toHaveBeenCalledTimes(1);
    expect(estado.push).not.toHaveBeenCalled();
  });

  it("no iPhone, o clique leva à tela do passo a passo", async () => {
    estado.convite = "passos";
    const user = await abrirOMenu();
    const item = await screen.findByTestId("instalar-aplicativo-no-menu");
    expect(item).toHaveTextContent("Instalar o aplicativo");
    await user.click(item);
    expect(estado.push).toHaveBeenCalledWith("/app/settings/aplicativo");
    expect(estado.pedirInstalacao).not.toHaveBeenCalled();
  });
});
