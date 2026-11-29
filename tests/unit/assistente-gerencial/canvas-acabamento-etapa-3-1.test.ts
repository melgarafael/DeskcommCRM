// Contratos estruturais independentes de formatação; a prova de comportamento está nos testes de componente.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const ler = (caminho: string) => readFileSync(caminho, "utf8").replace(/\s+/g, "");
const ferramentas = ler("components/assistente-gerencial/mapa/MapaFerramentas.tsx");
const espaco = ler("components/assistente-gerencial/mapa/AssistenteEspacoVisual.tsx");
const chat = ler("components/assistente-gerencial/AssistenteChat.tsx");

describe("acabamento compacto do canvas (etapa 3.1)", () => {
  it("usa o painel global em lado oposto à janela e mantém a nota recolhível", () => {
    const painel = ferramentas.slice(
      ferramentas.indexOf("functionPainelDoTopico"),
      ferramentas.indexOf("exportfunctionMapaFerramentas"),
    );
    expect(painel).toContain("ladoDoPainelCanvas");
    expect(painel).toContain("painelCanvasFlutuante");
    expect(painel).toContain("painelCanvasLado[ladoPainel]");
    expect(painel).toContain("overflow-y-auto");
    expect(painel).toContain("<details");
    expect(painel).toContain("<Textarea");
    expect(painel).toContain("salvarNota");
    for (const operacao of [
      "atualizarTopico",
      "adicionarTopico",
      "adicionarIrmao",
      "excluirTopico",
    ]) {
      expect(painel).toContain(`mapa.${operacao}`);
    }
  });

  it("alinha controles ao recuo do AppShell sem reposicionar o canvas", () => {
    expect(ferramentas).toContain("sm:left-10");
    expect(espaco).toContain("sm:right-10");
    expect(espaco).toContain("sm:top-10");
    expect(espaco).toContain("<CanvasMapaMental/>");
    expect(espaco).not.toContain("Mostrarmapa");
  });

  it("preserva as três apresentações e o histórico em memória", () => {
    expect(espaco).toContain('setModoConversa("sobreposta")');
    expect(espaco).toContain('setModoConversa("oculta")');
    expect(espaco).toContain('setModoConversa("flutuante")');
    expect(espaco).toContain(
      "!janelaFlutuante&&<AssistenteChatsobreMapaocultarMensagens={mensagensOcultas}/>",
    );
    expect(chat).toContain("historico={!ocultarMensagens&&mostrarHistorico");
    expect(chat).toContain("<AssistenteComposer");
    expect(chat).not.toContain("ocultarMensagens&&setMensagens");
  });
});
