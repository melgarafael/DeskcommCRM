import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type * as ModuloDeAuth from "@/hooks/auth/AuthProvider";

import { CHANNEL_PROVIDER_META } from "@/lib/channels/capabilities";

import { ModeloDaCampanha } from "./ModeloDaCampanha";

const papel = vi.hoisted(() => ({ atual: "admin" }));
vi.mock("@/hooks/auth/AuthProvider", async (original) => ({
  ...(await original<typeof ModuloDeAuth>()),
  useAuth: () => ({ user: { is_platform_admin: false }, activeOrg: { role: papel.atual } }),
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));
vi.mock("@/hooks/campanhas/useCampanhas", () => ({
  useModelosDaCampanha: () => ({ data: { modelos: [] }, isLoading: false, isFetching: false, refetch: vi.fn() }),
}));

function montar(role: string) {
  papel.atual = role;
  render(
    <ModeloDaCampanha
      channelSessionId="canal-1"
      provider={CHANNEL_PROVIDER_META}
      valor={null}
      onChange={vi.fn()}
    />,
  );
}

it("o administrador abre a tela de modelos em outra aba", () => {
  montar("admin");
  const link = screen.getByRole("link", { name: "Criar ou editar modelos" });
  expect(link.getAttribute("href")).toMatch(/^\/app\/connections\?aba=.+&sub=templates$/);
  expect(link).toHaveAttribute("target", "_blank");
});

it("o gerente lê a quem pedir o modelo, sem o link", () => {
  montar("manager");
  expect(screen.getByText(/Não achou o modelo\?/)).toHaveTextContent(
    "Peça a quem administra para criar ou editar modelos",
  );
  expect(screen.queryByRole("link")).toBeNull();
});
