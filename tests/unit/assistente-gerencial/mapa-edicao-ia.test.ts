import { describe, expect, it } from "vitest";
import { executarPlanoMapa, planoMapaSchema } from "@/lib/assistente-gerencial/mapa/edicao-ia";
import { mapaParaIaSchema } from "@/lib/assistente-gerencial/mapa/projecao";

const vazio = () => ({ nodes: [], edges: [] });

describe("Assistente Gerencial — edições visuais propostas pela IA", () => {
  it("cria um mapa com tópicos conectados por refs, sem executar ações reais", () => {
    const antes = vazio();
    const resultado = executarPlanoMapa(antes, {
      operacoes: [
        { tipo: "criar", ref: "novo_raiz", label: "Plano comercial" },
        { tipo: "criar", ref: "novo_a", pai: "novo_raiz", label: "Captação", tom: "destaque" },
        { tipo: "criar", ref: "novo_b", pai: "novo_raiz", label: "Retenção" },
      ],
    });
    expect(antes.nodes).toHaveLength(0);
    expect(resultado.grafo.nodes.map((n) => n.data.label)).toEqual([
      "Plano comercial",
      "Captação",
      "Retenção",
    ]);
    expect(resultado.grafo.edges).toHaveLength(2);
    expect(resultado.grafo.edges.every((e) => e.source === resultado.grafo.nodes[0]?.id)).toBe(
      true,
    );
    expect(resultado.grafo.nodes[1]?.data.tom).toBe("destaque");
    expect(mapaParaIaSchema.safeParse(resultado.grafo).success).toBe(true);
  });

  it("permite editar, mover e organizar sem apagar o restante", () => {
    const primeiro = executarPlanoMapa(vazio(), {
      operacoes: [{ tipo: "criar", ref: "novo_raiz", label: "Raiz" }],
    }).grafo;
    const id = primeiro.nodes[0]!.id;
    const alterado = executarPlanoMapa(primeiro, {
      operacoes: [
        { tipo: "editar", id, label: "Raiz revisada", nota: "Estratégia" },
        { tipo: "mover", id, x: 900, y: 600 },
      ],
    }).grafo;
    expect(alterado.nodes[0]).toMatchObject({
      position: { x: 900, y: 600 },
      data: { label: "Raiz revisada", nota: "Estratégia" },
    });
    expect(primeiro.nodes[0]?.data.label).toBe("Raiz");
  });

  it("recusa lote inteiro se alguma referência for inválida", () => {
    const antes = vazio();
    expect(() =>
      executarPlanoMapa(antes, {
        operacoes: [
          { tipo: "criar", ref: "novo_1", label: "Primeiro" },
          { tipo: "editar", id: "nao-existe", label: "Inexistente" },
        ],
      }),
    ).toThrow();
    expect(antes.nodes).toHaveLength(0);
  });

  it("impede mais de 18 ações, dados arbitrários e entradas malformadas", () => {
    expect(
      planoMapaSchema.safeParse({
        operacoes: Array.from({ length: 19 }, (_, i) => ({
          tipo: "criar",
          ref: `novo_${i}`,
          label: "x",
        })),
      }).success,
    ).toBe(false);
    expect(
      planoMapaSchema.safeParse({
        operacoes: [{ tipo: "excluir", id: "abc", external_action: "send_whatsapp" }],
      }).success,
    ).toBe(false);
    expect(
      mapaParaIaSchema.safeParse({
        nodes: [{ id: "a", position: { x: 0, y: 0 }, data: { label: "X", script: "code" } }],
        edges: [],
      }).success,
    ).toBe(false);
    expect(
      mapaParaIaSchema.safeParse({ nodes: [], edges: [{ source: "a", target: "b" }] }).success,
    ).toBe(false);
  });

  it("recusa exclusão/reorganização ineficaz sem fabricar sucesso", () => {
    expect(() => executarPlanoMapa(vazio(), { operacoes: [{ tipo: "organizar" }] })).toThrow(
      "não alterou",
    );
  });
});
