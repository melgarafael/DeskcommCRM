import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { ConfiguracaoDeCampanhas } from "./_client";

const save = vi.hoisted(() => vi.fn());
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
