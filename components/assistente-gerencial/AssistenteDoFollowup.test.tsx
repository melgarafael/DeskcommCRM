import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { FlowGraph } from "@/lib/followup/graph-schema";

vi.mock("./useHistoricoCanvas", () => ({
  useHistoricoCanvas: () => ({ pronto: true, erroHistorico: null }),
}));
const post = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/client", () => ({ apiClient: { post } }));
vi.mock("@/lib/followup/graph-mappers", () => ({
  graphsEqual: (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn() } }));
vi.mock("./AssistenteComposer", () => ({
  useEscolhaDoAssistente: () => ({ escolha: { provider: "openai-assinatura", model: "modelo" } }),
  AssistenteComposer: ({
    value,
    onChange,
    onSubmit,
    onExpandir,
  }: {
    value: string;
    onChange: (value: string) => void;
    onSubmit: (event: React.FormEvent<HTMLFormElement>) => void;
    onExpandir?: () => void;
  }) => (
    <form onSubmit={onSubmit} aria-label="Composer de teste">
      <input aria-label="Pergunta" value={value} onChange={(e) => onChange(e.target.value)} />
      <button type="button" onClick={onExpandir}>
        Abrir campo
      </button>
      <button type="submit">Enviar</button>
    </form>
  ),
}));

import { AssistenteDoFollowup } from "./AssistenteDoFollowup";
import { useJanelaAssistenteCanvas } from "./useJanelaAssistenteCanvas";

const grafoInicial = { nodes: [], edges: [] } as unknown as FlowGraph;
afterEach(() => {
  cleanup();
  post.mockReset();
});

function enviar(texto: string) {
  fireEvent.change(screen.getByRole("textbox", { name: "Pergunta" }), { target: { value: texto } });
  fireEvent.click(screen.getByRole("button", { name: "Enviar" }));
}

describe("histórico do assistente de follow-up", () => {
  it("leva a mesma conversa para a janela e de volta sem perder o rascunho", async () => {
    post.mockResolvedValue({
      data: { resposta: "O fluxo está pronto para revisão.", edicao: null },
    });
    function EditorComJanela() {
      const janela = useJanelaAssistenteCanvas();
      return (
        <AssistenteDoFollowup
          flowId="fluxo"
          grafo={grafoInicial}
          onAplicar={() => true}
          janela={janela}
        />
      );
    }
    render(<EditorComJanela />);
    expect(
      screen.queryByRole("button", { name: "Abrir assistente em janela flutuante" }),
    ).toBeNull();
    enviar("Explique o fluxo");
    await waitFor(() => expect(screen.getByText("O fluxo está pronto para revisão.")).toBeTruthy());
    expect(
      within(
        screen.getByRole("region", { name: "Histórico do assistente do follow-up" }),
      ).getByRole("button", { name: "Abrir assistente em janela flutuante" }),
    ).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox", { name: "Pergunta" }), {
      target: { value: "Mais uma dúvida" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Abrir assistente em janela flutuante" }));
    const dialogo = screen.getByRole("dialog", { name: "Assistente do fluxo" });
    expect(dialogo).toBeTruthy();
    expect(
      within(dialogo).queryByRole("button", { name: "Recolher histórico do assistente" }),
    ).toBeNull();
    expect(within(dialogo).getByLabelText("Sua mensagem").className).toContain("bg-card");
    expect(screen.getByText("O fluxo está pronto para revisão.")).toBeTruthy();
    expect((screen.getByRole("textbox", { name: "Pergunta" }) as HTMLInputElement).value).toBe(
      "Mais uma dúvida",
    );
    fireEvent.click(screen.getByRole("button", { name: "Trazer conversa para a página" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("O fluxo está pronto para revisão.")).toBeTruthy();
    expect((screen.getByRole("textbox", { name: "Pergunta" }) as HTMLInputElement).value).toBe(
      "Mais uma dúvida",
    );
  });

  it("mantém o composer e o histórico ao recolher; uma resposta não expande sozinha", async () => {
    let responder!: (value: unknown) => void;
    post.mockReturnValue(
      new Promise((resolve) => {
        responder = resolve;
      }),
    );
    render(<AssistenteDoFollowup flowId="fluxo" grafo={grafoInicial} onAplicar={() => true} />);
    enviar("Como funciona este fluxo?");
    expect(screen.getByText("Consultando a IA e analisando o fluxo...")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Recolher histórico do assistente" }));
    expect(screen.getByRole("form", { name: "Composer de teste" })).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "Expandir histórico do assistente" })
        .getAttribute("aria-expanded"),
    ).toBe("false");
    responder({ data: { resposta: "O fluxo espera 30 minutos.", edicao: null } });
    await waitFor(() => expect(screen.getByText("1 nova")).toBeTruthy());
    expect(
      screen
        .getByRole("button", { name: "Expandir histórico do assistente" })
        .getAttribute("aria-expanded"),
    ).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Expandir histórico do assistente" }));
    const historico = screen.getByRole("log");
    expect(within(historico).queryByText("Você")).toBeNull();
    expect(within(historico).getByLabelText("Sua mensagem").className).toContain("rounded-xl");
    expect(within(historico).getByText("Assistente")).toBeTruthy();
    expect(within(historico).getByText("O fluxo espera 30 minutos.")).toBeTruthy();
    expect(screen.queryByText("1 nova")).toBeNull();
    expect(screen.queryByText("Consultando a IA e analisando o fluxo...")).toBeNull();
  });

  it("marca somente edição aplicada e preserva o desfazer", async () => {
    const grafoEditado = { nodes: [{ id: "novo" }], edges: [] } as unknown as FlowGraph;
    post.mockResolvedValue({
      data: {
        resposta: "Preparei uma espera.",
        edicao: { graph: grafoEditado, descricao: "espera" },
      },
    });
    const onAplicar = vi.fn(() => true);
    const tela = render(
      <AssistenteDoFollowup flowId="fluxo" grafo={grafoInicial} onAplicar={onAplicar} />,
    );
    enviar("Adicione uma espera");
    await waitFor(() =>
      expect(screen.getByText("Edição aplicada ao rascunho · ainda não salva")).toBeTruthy(),
    );
    expect(onAplicar).toHaveBeenCalledTimes(1);
    expect(
      screen
        .getByRole("button", { name: "Expandir histórico do assistente" })
        .getAttribute("aria-expanded"),
    ).toBe("false");
    expect(screen.getByText("Rascunho atualizado · não salvo")).toBeTruthy();
    tela.rerender(
      <AssistenteDoFollowup flowId="fluxo" grafo={grafoEditado} onAplicar={onAplicar} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Expandir histórico do assistente" }));
    fireEvent.click(screen.getByRole("button", { name: "Desfazer última alteração da IA" }));
    await waitFor(() => expect(onAplicar).toHaveBeenCalledTimes(2));
    expect(screen.queryByText("Edição aplicada ao rascunho · ainda não salva")).toBeNull();
    expect(screen.getByText("Desfiz minha última edição no rascunho.")).toBeTruthy();
  });

  it("mantém o histórico aberto quando a IA apenas responde", async () => {
    post.mockResolvedValue({ data: { resposta: "Este fluxo aguarda dois dias.", edicao: null } });
    render(<AssistenteDoFollowup flowId="fluxo" grafo={grafoInicial} onAplicar={() => true} />);
    enviar("Explique o fluxo");
    await waitFor(() => expect(screen.getByText("Este fluxo aguarda dois dias.")).toBeTruthy());
    expect(
      screen
        .getByRole("button", { name: "Recolher histórico do assistente" })
        .getAttribute("aria-expanded"),
    ).toBe("true");
  });

  it("esconde somente a apresentação do histórico ao liberar o canvas", async () => {
    post.mockResolvedValue({ data: { resposta: "Fluxo preparado.", edicao: null } });
    const retomar = vi.fn();
    const tela = render(
      <AssistenteDoFollowup
        flowId="fluxo"
        grafo={grafoInicial}
        onAplicar={() => true}
        onRetomarConversa={retomar}
      />,
    );
    enviar("Mostre o fluxo");
    await waitFor(() => expect(screen.getByText("Fluxo preparado.")).toBeTruthy());
    tela.rerender(
      <AssistenteDoFollowup
        flowId="fluxo"
        grafo={grafoInicial}
        onAplicar={() => true}
        canvasLivre
        sinalCanvas={1}
        onRetomarConversa={retomar}
      />,
    );
    expect(screen.queryByRole("log")).toBeNull();
    expect(screen.getByRole("form", { name: "Composer de teste" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Abrir campo" }));
    expect(retomar).toHaveBeenCalledTimes(1);
    tela.rerender(
      <AssistenteDoFollowup
        flowId="fluxo"
        grafo={grafoInicial}
        onAplicar={() => true}
        sinalCanvas={1}
        onRetomarConversa={retomar}
      />,
    );
    expect(screen.getByText("Fluxo preparado.")).toBeTruthy();
  });

  it("mostra erro sem apagar a conversa nem esconder o composer", async () => {
    post.mockRejectedValue(new Error("A consulta falhou."));
    render(<AssistenteDoFollowup flowId="fluxo" grafo={grafoInicial} onAplicar={() => true} />);
    enviar("Explique o fluxo");
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain("A consulta falhou."),
    );
    expect(screen.getByRole("form", { name: "Composer de teste" })).toBeTruthy();
    expect(screen.getByText("Explique o fluxo")).toBeTruthy();
  });
});
