import { describe, expect, it } from "vitest";
import {
  aplicarEdicaoAoRascunho,
  type EdicaoSolicitada,
} from "@/lib/assistente-gerencial/edicao-do-grafo";
import type { FlowGraph } from "@/lib/followup/graph-schema";

const inicial: FlowGraph = {
  nodes: [
    { id: "inicio", type: "trigger", label: "Início", position: { x: 0, y: 0 }, config: {} },
    {
      id: "fim",
      type: "end",
      label: "Fim",
      position: { x: 250, y: 0 },
      config: { outcome: "exhausted" },
    },
  ],
  edges: [
    { id: "e1", source: "inicio", target: "fim", priority: 0, condition: { type: "always" } },
  ],
};
const tarefa = (ops: EdicaoSolicitada["operacoes"]): EdicaoSolicitada => ({
  explicacao: "Editei o rascunho.",
  operacoes: ops,
});

describe("assistente especializado — edição de follow-up", () => {
  it("troca apenas a segunda espera adaptativa por dois dias fixos", () => {
    const esperas = ["primeira", "segunda", "terceira"].map((id, indice) => ({
      id,
      label: id,
      type: "wait" as const,
      position: { x: indice * 100, y: 0 },
      config: { mode: "smart" as const, min_ms: 172800000, max_ms: 180000000 },
    }));
    const caminho = ["inicio", ...esperas.map((no) => no.id), "fim"];
    const grafo: FlowGraph = {
      nodes: [inicial.nodes[0]!, ...esperas, inicial.nodes[1]!],
      edges: caminho.slice(1).map((target, i) => ({
        id: "e" + i,
        source: caminho[i]!,
        target,
        priority: 0,
        condition: { type: "always" },
      })),
    };
    const esperado = structuredClone(grafo);
    const fixa = { mode: "fixed" as const, duration_ms: 172800000 };
    esperado.nodes[2] = { ...esperas[1]!, config: fixa };
    const resultado = aplicarEdicaoAoRascunho(
      grafo,
      tarefa([
        {
          tipo: "editar_no",
          id: "segunda",
          config_json: JSON.stringify(fixa),
        },
      ]),
    );
    expect(resultado.graph).toEqual(esperado);
    expect(grafo.nodes[2]?.config).toEqual(esperas[1]?.config);
  });
  it("edita um nó existente sem reconstruir nem apagar os demais", () => {
    const alterado = aplicarEdicaoAoRascunho(
      inicial,
      tarefa([{ tipo: "editar_no", id: "fim", titulo: "Encerramento" }]),
    );
    expect(alterado.graph.nodes.find((n) => n.id === "fim")?.label).toBe("Encerramento");
    expect(alterado.graph.edges).toEqual(inicial.edges);
    expect(inicial.nodes.find((n) => n.id === "fim")?.label).toBe("Fim");
  });
  it("cria e conecta um nó via referência temporária", () => {
    const alterado = aplicarEdicaoAoRascunho(
      inicial,
      tarefa([
        {
          tipo: "adicionar_no",
          ref: "espera",
          classe: "wait",
          titulo: "Esperar 30 minutos",
          config_json: '{"mode":"fixed","duration_ms":1800000}',
          depois_de: "inicio",
        },
        { tipo: "conectar", origem: "inicio", destino: "espera" },
      ]),
    );
    const novo = alterado.graph.nodes.find((n) => n.type === "wait");
    expect(novo).toBeDefined();
    expect(alterado.graph.edges.some((e) => e.source === "inicio" && e.target === novo?.id)).toBe(
      true,
    );
    expect(alterado.graph.nodes).toHaveLength(3);
  });
  it("recusa configuração inválida e não altera o grafo recebido", () => {
    expect(() =>
      aplicarEdicaoAoRascunho(
        inicial,
        tarefa([{ tipo: "editar_no", id: "fim", config_json: '{"outcome":"qualquer"}' }]),
      ),
    ).toThrow();
    expect(inicial.nodes[1]?.config).toEqual({ outcome: "exhausted" });
  });
  it("não deixa a IA remover o gatilho", () => {
    expect(() =>
      aplicarEdicaoAoRascunho(inicial, tarefa([{ tipo: "remover_no", id: "inicio" }])),
    ).toThrow();
  });
  it("nunca permite duplicação de conexão", () => {
    expect(() =>
      aplicarEdicaoAoRascunho(
        inicial,
        tarefa([{ tipo: "conectar", origem: "inicio", destino: "fim" }]),
      ),
    ).toThrow();
  });
  it("recusa nó de atendimento na superfície de follow-up", () => {
    expect(() =>
      aplicarEdicaoAoRascunho(
        inicial,
        tarefa([
          {
            tipo: "adicionar_no",
            classe: "collect",
            ref: "form",
            titulo: "Dados",
            config_json: "{}",
          },
        ]),
      ),
    ).toThrow();
  });
});
