import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type * as ModuloDeAuth from "@/hooks/auth/AuthProvider";

import { ConfiguracaoDeCampanhas } from "./_client";

const save = vi.hoisted(() => vi.fn());
const papel = vi.hoisted(() => ({ atual: "admin" }));
vi.mock("@/hooks/auth/AuthProvider", async (original) => ({
  ...(await original<typeof ModuloDeAuth>()),
  useAuth: () => ({ user: { is_platform_admin: false }, activeOrg: { role: papel.atual } }),
}));
vi.mock("@/hooks/contacts/useTelefoneExemplo", () => ({ useTelefoneExemplo: () => "" }));
vi.mock("@/hooks/campanhas/useConfiguracao", () => ({
  useConfiguracaoDeCampanhas: () => ({
    data: { configuracao: { atribuicao_horas: 72, janela_inicio_hora: null, janela_fim_hora: 18 } },
  }),
  useSalvarConfiguracao: () => ({ mutate: save }),
  useTextosSalvos: () => ({ data: [] }),
  useSalvarTexto: () => ({}),
  useApagarTexto: () => ({}),
  useExclusoes: () => ({ data: [] }),
  useExcluirNumero: () => ({}),
  useTirarDaExclusao: () => ({}),
}));

beforeEach(() => {
  papel.atual = "admin";
});

it("requires both default hours or neither, including previously saved defaults", () => {
  render(<ConfiguracaoDeCampanhas />);
  const button = screen.getByRole("button", { name: "Salvar padrões" });
  const end = screen.getByLabelText("Parar de enviar às (hora)");
  expect(button).toBeDisabled();
  expect(end).toHaveAccessibleDescription(/não agenda o início da campanha/);
  fireEvent.change(end, { target: { value: "" } });
  fireEvent.click(button);
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ janela_inicio_hora: null, janela_fim_hora: null }));
});

it("o administrador abre Conexões pela frase da proteção do número", () => {
  render(<ConfiguracaoDeCampanhas />);
  expect(screen.getByRole("link", { name: "Conexões › Proteção de envio" })).toHaveAttribute(
    "href",
    "/app/connections",
  );
});

it("o gerente lê onde fica a proteção do número, sem o link", () => {
  papel.atual = "manager";
  render(<ConfiguracaoDeCampanhas />);
  expect(screen.getByText(/Conexões › Proteção de envio/)).toBeVisible();
  expect(screen.queryByRole("link", { name: "Conexões › Proteção de envio" })).toBeNull();
});
