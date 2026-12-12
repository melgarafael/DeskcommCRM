import { describe, expect, it } from "vitest";
import { chamadasDaFerramenta } from "@/lib/assistente-gerencial/chamadas-ia";

describe("chamadas de ferramenta dos assistentes", () => {
  it("recupera a edição feita antes da resposta textual final", () => {
    const chamada = { toolName: "editar_rascunho", input: { operacoes: [] } };
    expect(
      chamadasDaFerramenta(
        {
          steps: [{ toolCalls: [chamada] }, { toolCalls: [] }],
          toolCalls: [],
        },
        "editar_rascunho",
      ),
    ).toEqual([chamada]);
  });

  it("não duplica a mesma chamada exposta no topo e nos passos", () => {
    const chamada = { toolName: "editar_rascunho", input: {} };
    expect(
      chamadasDaFerramenta(
        { steps: [{ toolCalls: [chamada] }], toolCalls: [chamada] },
        "editar_rascunho",
      ),
    ).toEqual([chamada]);
  });

  it("preserva as duas chamadas para que a rota recuse o lote", () => {
    const chamadas = [
      { toolName: "editar_rascunho", input: { id: 1 } },
      { toolName: "editar_rascunho", input: { id: 2 } },
    ];
    expect(
      chamadasDaFerramenta({ steps: [{ toolCalls: chamadas }], toolCalls: [] }, "editar_rascunho"),
    ).toHaveLength(2);
  });
});
