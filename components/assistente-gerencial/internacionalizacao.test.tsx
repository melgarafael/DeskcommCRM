import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";
import { AssistenteMensagem } from "./AssistenteMensagem";
import { ConteudoBlocoStudio } from "./mapa/BlocosStudio";
import { MapaSessaoProvider, useMapaSessao } from "./mapa/MapaSessao";
import { falhaDoAssistente } from "@/lib/assistente-gerencial/falha";
import { instrucaoDeIdioma, textoDoAssistente } from "@/lib/assistente-gerencial/textos";

afterEach(cleanup);

describe("idioma do Studio e dos assistentes", () => {
  it("traduz o rótulo acessível sem alterar a mensagem da pessoa", () => {
    render(
      <IdiomaProvider locale="es">
        <AssistenteMensagem role="user" content="Meu texto original" />
      </IdiomaProvider>,
    );
    expect(screen.getByLabelText("Tu mensaje")).toBeTruthy();
    expect(screen.getByText("Meu texto original")).toBeTruthy();
  });

  it.each([
    ["pt-BR", "Oportunidades criadas nos últimos 30 dias."],
    ["es", "Oportunidades creadas en los últimos 30 días."],
  ])("preserva a frase e os espaços no idioma %s", (locale, frase) => {
    render(
      <IdiomaProvider locale={locale}>
        <ConteudoBlocoStudio
          id="bloco"
          bloco={{ tipo: "indicadores", metrica: "abertos", periodo: 30 }}
        />
      </IdiomaProvider>,
    );
    expect(screen.getByText(frase)).toBeTruthy();
  });

  it("traduz os valores de apresentação do plano, preservando seu conteúdo", () => {
    render(
      <IdiomaProvider locale="es">
        <ConteudoBlocoStudio
          id="plano"
          bloco={{
            tipo: "plano",
            objetivo: "Meu objetivo",
            etapas: ["Minha etapa"],
            prioridade: "alta",
            status: "concluido",
          }}
        />
      </IdiomaProvider>,
    );
    expect(screen.getByText(/Completado/)).toBeTruthy();
    expect(screen.getByText(/prioridad Alta/)).toBeTruthy();
    expect(screen.getByText("Minha etapa")).toBeTruthy();
  });

  it("usa o idioma da sessão nas falhas sem mudar código e status", async () => {
    const response = falhaDoAssistente("es")(
      "history_unavailable",
      "Não foi possível carregar a conversa.",
      503,
    );
    expect(response.status).toBe(503);
    expect((await response.json()).error).toMatchObject({
      code: "history_unavailable",
      message: "No se pudo cargar la conversación.",
    });
    expect(instrucaoDeIdioma("es")).toContain("espanhol");
    expect(instrucaoDeIdioma("pt-BR")).toContain("português brasileiro");
    expect(
      textoDoAssistente("Proposta validada: {descricao}", "es", { descricao: "Mi cambio" }),
    ).toBe("Propuesta validada: Mi cambio");
  });

  it("mudar o idioma não apaga tópicos e só muda o padrão das próximas criações", async () => {
    function Conteudo() {
      const mapa = useMapaSessao();
      return (
        <>
          <button onClick={() => mapa.adicionarTopico()}>Criar</button>
          <button onClick={() => mapa.atualizarTopico(mapa.nodes[0]!.id, { label: "Texto meu" })}>
            Editar
          </button>
          <div>
            {mapa.nodes.map((n) => (
              <p key={n.id}>{n.data.label}</p>
            ))}
          </div>
        </>
      );
    }
    function Tela({ locale }: { locale: string }) {
      return (
        <IdiomaProvider locale={locale}>
          <MapaSessaoProvider>
            <Conteudo />
          </MapaSessaoProvider>
        </IdiomaProvider>
      );
    }
    const view = render(<Tela locale="es" />);
    fireEvent.click(screen.getByText("Criar"));
    expect(screen.getByText("Nuevo tema")).toBeTruthy();
    fireEvent.click(screen.getByText("Editar"));
    view.rerender(<Tela locale="pt-BR" />);
    await waitFor(() => expect(screen.getByText("Texto meu")).toBeTruthy());
    fireEvent.click(screen.getByText("Criar"));
    expect(screen.getByText("Novo tópico")).toBeTruthy();
    expect(screen.getByText("Texto meu")).toBeTruthy();
  });
});
