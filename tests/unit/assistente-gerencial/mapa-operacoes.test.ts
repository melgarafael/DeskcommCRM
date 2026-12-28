import { describe, expect, it } from "vitest";
import { criarTopicoCentral, type GrafoMental } from "@/lib/assistente-gerencial/mapa/estado";
import {
  conectarTopicos,
  editarTopico,
  novoIrmao,
  novoTopico,
  organizarMapa,
  removerTopico,
} from "@/lib/assistente-gerencial/mapa/operacoes";

const inicial = (): GrafoMental => ({ nodes: [criarTopicoCentral()], edges: [] });

describe("Canvas Inteligente — operações manuais", () => {
  it("cria subtópico conectado sem modificar a árvore original", () => {
    const antes = inicial();
    const depois = novoTopico(antes, "filho", "topico-central");
    expect(antes.nodes).toHaveLength(1);
    expect(antes.edges).toHaveLength(0);
    expect(depois.nodes).toHaveLength(2);
    expect(depois.edges[0]).toMatchObject({ source: "topico-central", target: "filho" });
  });
  it("liga novos blocos à saída inferior escolhida sem trocar outras conexões", () => {
    const esquerda = novoTopico(inicial(), "esquerda", "topico-central", "saida-inferior-esquerda");
    const direita = novoTopico(esquerda, "direita", "topico-central", "saida-inferior-direita");
    expect(direita.edges.map((edge) => edge.sourceHandle)).toEqual([
      "saida-inferior-esquerda",
      "saida-inferior-direita",
    ]);
    expect(direita.edges.map((edge) => edge.target)).toEqual(["esquerda", "direita"]);
    expect(esquerda.edges).toHaveLength(1);
  });

  it("cria um tópico irmão mantendo o mesmo pai", () => {
    const comFilho = novoTopico(inicial(), "filho", "topico-central");
    const grafo = novoIrmao(comFilho, "filho", "irmao");
    expect(grafo.edges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ source: "topico-central", target: "filho" }),
        expect.objectContaining({ source: "topico-central", target: "irmao" }),
      ]),
    );
  });

  it("rejeita conexão duplicada, circular consigo mesmo e origem ausente", () => {
    const grafo = novoTopico(inicial(), "filho", "topico-central");
    expect(conectarTopicos(grafo, "topico-central", "filho")).toBe(grafo);
    expect(conectarTopicos(grafo, "filho", "filho")).toBe(grafo);
    expect(conectarTopicos(grafo, "nao-existe", "filho")).toBe(grafo);
  });

  it("editar preserva as demais propriedades e remover limpa ligações órfãs", () => {
    const grafo = novoTopico(inicial(), "filho", "topico-central");
    const editado = editarTopico(grafo, "filho", { label: "Estratégia", tom: "destaque" });
    expect(editado.nodes[1]!.data).toMatchObject({ label: "Estratégia", tom: "destaque" });
    expect(grafo.nodes[1]!.data.label).toBe("Novo subtópico");
    const removido = removerTopico(editado, "filho");
    expect(removido.nodes).toHaveLength(1);
    expect(removido.edges).toHaveLength(0);
  });

  it("reorganiza sem trocar os IDs, apagar conexões ou mutar o original", () => {
    const grafo = novoTopico(novoTopico(inicial(), "a", "topico-central"), "b", "topico-central");
    const organizado = organizarMapa(grafo);
    expect(organizado.nodes.map((n) => n.id)).toEqual(grafo.nodes.map((n) => n.id));
    expect(organizado.edges).toEqual(grafo.edges);
    expect(organizado.nodes[1]!.position.x).toBeGreaterThan(organizado.nodes[0]!.position.x);
    expect(organizado.nodes[2]!.position.y).toBeGreaterThan(organizado.nodes[1]!.position.y);
    expect(organizarMapa(organizado)).toBe(organizado); // organizar duas vezes não cria outro undo
  });

  it("não entra em loop com conexão circular manual", () => {
    const grafo = novoTopico(inicial(), "filho", "topico-central");
    const circular = conectarTopicos(grafo, "filho", "topico-central");
    expect(organizarMapa(circular).nodes).toHaveLength(2);
  });
});
