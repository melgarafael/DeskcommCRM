import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AssistenteEspacoVisual } from "./AssistenteEspacoVisual";

const mock = vi.hoisted(() => ({
  modo: "sobreposta",
  retry: vi.fn(),
  setMensagens: vi.fn(),
  setPronto: vi.fn(),
  carregar: vi.fn(),
}));
vi.mock("../useHistoricoCanvas", () => ({
  useHistoricoCanvas: () => ({
    pronto: false,
    erroHistorico: "Não foi possível carregar a conversa anterior.",
    tentarNovamente: mock.retry,
  }),
}));
vi.mock("../AssistenteHistorico", () => ({
  useAssistenteHistorico: () => ({
    mensagens: [],
    setMensagens: mock.setMensagens,
    setHistoricoPronto: mock.setPronto,
  }),
}));
vi.mock("./MapaSessao", () => ({
  useMapaSessao: () => ({ modoConversa: mock.modo, carregarEspaco: mock.carregar }),
}));
vi.mock("./CanvasMapaMental", () => ({ CanvasMapaMental: () => null }));
vi.mock("./MapaFerramentas", () => ({ MapaFerramentas: () => null }));
vi.mock("../AssistenteChat", () => ({ AssistenteChat: () => null }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("recuperação visível do histórico do Studio", () => {
  it.each(["sobreposta", "oculta", "flutuante"])(
    "explica a falha e permite tentar novamente no modo %s",
    (modo) => {
      mock.modo = modo;
      render(<AssistenteEspacoVisual espaco={null} />);
      expect(screen.getByRole("alert").textContent).toContain("Não foi possível carregar");
      fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
      expect(mock.retry).toHaveBeenCalledOnce();
    },
  );
});
