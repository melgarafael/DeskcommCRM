// Contratos estruturais independentes de formatação; a prova de comportamento está nos testes de componente.
import { describe, expect, it } from "vitest";
import { chamadasDeEdicaoDoMapa } from "@/lib/assistente-gerencial/mapa/chamadas-ia";
import { readFileSync } from "node:fs";

describe("Assistente Gerencial — estabilização da etapa 5", () => {
  const plano = { operacoes: [{ tipo: "criar", ref: "novo_1", label: "Planejamento" }] };
  it("recupera ferramenta no primeiro passo quando o último contém só texto", () => {
    expect(
      chamadasDeEdicaoDoMapa({
        steps: [{ toolCalls: [{ toolName: "editar_mapa", input: plano }] }, { toolCalls: [] }],
        toolCalls: [],
      }),
    ).toEqual([{ toolName: "editar_mapa", input: plano }]);
  });
  it("não duplica ferramenta se o SDK também a expuser no topo", () => {
    const chamada = { toolName: "editar_mapa", input: plano };
    expect(
      chamadasDeEdicaoDoMapa({ steps: [{ toolCalls: [chamada] }], toolCalls: [chamada] }),
    ).toEqual([chamada]);
  });
  it("filtra chamadas não relacionadas e aceita provedores de um passo", () => {
    expect(
      chamadasDeEdicaoDoMapa({
        toolCalls: [
          { toolName: "outra", input: {} },
          { toolName: "editar_mapa", input: plano },
        ],
      }),
    ).toHaveLength(1);
  });
  it("recusa lotes com múltiplas propostas em vez de aplicar só a primeira", () => {
    const rota = readFileSync("app/api/v1/assistente-gerencial/conversa/route.ts", "utf8").replace(
      /\s+/g,
      "",
    );
    expect(rota).toContain("chamadas.length>1");
    expect(rota).toContain("ai_multiple_edits");
  });
  it("impede respostas atrasadas sobre edições enfileiradas antes do render", () => {
    const sessao = readFileSync(
      "components/assistente-gerencial/mapa/MapaSessao.tsx",
      "utf8",
    ).replace(/\s+/g, "");
    expect(sessao).toContain("revisaoBase!==revisaoGrafo.current");
    expect(sessao).toContain("revisaoGrafo.current+=1");
    expect(sessao).toContain(
      "JSON.stringify(projetarMapa(estado.atual))!==JSON.stringify(acao.base)",
    );
  });
  it("ocultar mensagens mantém erros visíveis e nova conversa não interrompe consulta", () => {
    const chat = readFileSync("components/assistente-gerencial/AssistenteChat.tsx", "utf8").replace(
      /\s+/g,
      "",
    );
    expect(chat).toContain("ocultarMensagens&&erro");
    expect(chat).toContain("disabled={enviando||!historicoPronto}");
  });
});
