import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { AssistenteComposer, type useEscolhaDoAssistente } from "./AssistenteComposer";

vi.mock("./AssistenteHistorico", () => ({ useSelecaoGerencialCompartilhada: () => null }));

afterEach(cleanup);

const escolha = {
  escolha: { provider: "openai", model: "modelo" },
  provider: "openai",
  model: "modelo",
  provedores: [{ id: "openai", rotulo: "OpenAI API" }],
  modelos: [{ model_id: "modelo", display_name: "Modelo", is_default_for_provider: true }],
  ativos: new Set(["openai"]),
  mudarProvedor: vi.fn(),
  setModel: vi.fn(),
  carregandoCatalogo: false,
  carregandoModelos: false,
  erro: null,
} as unknown as ReturnType<typeof useEscolhaDoAssistente>;

function Exemplo({ edicoesAplicadas = 0 }: { edicoesAplicadas?: number }) {
  const [texto, setTexto] = useState("");
  return (
    <AssistenteComposer
      id="teste"
      value={texto}
      onChange={setTexto}
      onSubmit={(event) => {
        event.preventDefault();
        setTexto("");
      }}
      onEnter={() => setTexto("")}
      escolha={escolha}
      recolhivel
      recolherSinal={edicoesAplicadas}
    />
  );
}

describe("composer recolhível do follow-up", () => {
  it("mostra só o ícone da IA fechado e continua aberto após enviar uma pergunta", () => {
    render(<Exemplo />);
    expect(screen.getByRole("button", { name: /Pergunte ao Assistente/ })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Selecionar IA: OpenAI API" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Pergunte ao Assistente/ }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Como funciona?" } });
    fireEvent.click(screen.getByRole("button", { name: "Enviar mensagem" }));
    expect(screen.getByRole("textbox")).toBeTruthy();
  });

  it("recolhe somente quando o editor confirma uma edição", () => {
    const tela = render(<Exemplo />);
    fireEvent.click(screen.getByRole("button", { name: /Pergunte ao Assistente/ }));
    expect(screen.getByRole("textbox")).toBeTruthy();
    tela.rerender(<Exemplo edicoesAplicadas={1} />);
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("reserva uma porta explícita para entrada adicional sem enviar automaticamente", () => {
    const enviar = vi.fn();
    render(
      <AssistenteComposer
        id="entrada-adicional"
        value="texto revisável"
        onChange={() => undefined}
        onSubmit={(event) => {
          event.preventDefault();
          enviar();
        }}
        onEnter={enviar}
        escolha={escolha}
        acaoDeEntrada={<button type="button">Entrada futura</button>}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Entrada futura" }));
    expect(enviar).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox")).toHaveValue("texto revisável");
  });
});
