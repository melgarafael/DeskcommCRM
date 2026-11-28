// Contratos estruturais independentes de formatação; a prova de comportamento está nos testes de componente.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const ler = (arquivo: string) => readFileSync(arquivo, "utf8").replace(/\s+/g, "");
const espaco = ler("components/assistente-gerencial/mapa/AssistenteEspacoVisual.tsx");
const chat = ler("components/assistente-gerencial/AssistenteChat.tsx");
const janela = ler("components/assistente-gerencial/AssistenteFlutuante.tsx");

describe("Assistente Gerencial mantém um único canvas com três apresentações de conversa", () => {
  it("monta exatamente um mapa, independentemente do modo de conversa", () => {
    expect(espaco.match(/<CanvasMapaMental\s*\/>/g)).toHaveLength(1);
    expect(espaco).not.toMatch(/\{[^}]+&&\s*<CanvasMapaMental/);
    expect(espaco).toContain("<MapaFerramentas/>");
    expect(espaco).toContain("!janelaFlutuante&&<AssistenteChatsobreMapa");
  });

  it("oferece três estados exclusivos sem botão para desligar o mapa", () => {
    for (const modo of ["sobreposta", "oculta", "flutuante"]) {
      expect(espaco).toContain(`setModoConversa("${modo}")`);
    }
    expect(espaco).not.toContain("Mostrarmapa");
    expect(espaco).not.toContain("Ocultarmapa");
    expect(espaco).toContain("aria-pressed={mensagensOcultas}");
    expect(espaco).toContain("aria-pressed={janelaFlutuante}");
  });

  it("ocultar mensagens preserva composer e rola somente a lista do chat", () => {
    expect(chat).toContain("historico={!ocultarMensagens&&mostrarHistorico");
    expect(chat).toContain("sobreMapa&&ocultarMensagens&&erro");
    expect(chat).toContain("<AssistenteCanvasOverlay");
    expect(chat).toContain("<AssistenteComposer");
    expect(chat).toContain("rolagemMensagens.current");
    expect(chat).toContain("lista.scrollTop=lista.scrollHeight");
    expect(chat).not.toContain("fim.current?.scrollIntoView");
    expect(chat).toContain("<AssistenteMensagem");
    expect(chat).toContain("classeHistoricoCanvas");
  });

  it("a janela é a já existente e mantém histórico compartilhado", () => {
    expect(janela).toContain('mapa?.modoConversa==="flutuante"');
    expect(janela).toContain("<AssistenteChatcompacto");
    expect(janela).toContain("onExpandir={naPaginaDoAssistente");
    expect(janela).toContain("onFechar={naPaginaDoAssistente");
  });
});
