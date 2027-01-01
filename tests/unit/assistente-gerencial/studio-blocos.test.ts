import { describe, expect, it } from "vitest";
import {
  blocoInicial,
  blocoStudioSchema,
  bibliotecaStudio,
} from "@/lib/assistente-gerencial/studio/blocos";
import { executarPlanoMapa } from "@/lib/assistente-gerencial/mapa/edicao-ia";
import {
  mapaParaIaSchema,
  projetarMapa,
  reconstruirMapa,
} from "@/lib/assistente-gerencial/mapa/projecao";
import { editarTopico, novoIrmao, novoTopico } from "@/lib/assistente-gerencial/mapa/operacoes";
import { criarTopicoCentral } from "@/lib/assistente-gerencial/mapa/estado";

describe("Studio visual no mesmo canvas", () => {
  it("adiciona bloco pela saída de um nó sem perder conteúdo nem conexões existentes", () => {
    const inicial = { nodes: [criarTopicoCentral()], edges: [] };
    const comFilho = novoTopico(inicial, "filho", "topico-central");
    const comBloco = novoTopico(comFilho, "indicador", "topico-central");
    const resultado = editarTopico(comBloco, "indicador", {
      label: "Indicador CRM",
      bloco: blocoInicial("indicadores"),
    });
    expect(resultado.nodes.map((no) => no.id)).toEqual(["topico-central", "filho", "indicador"]);
    expect(resultado.edges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ source: "topico-central", target: "filho" }),
        expect.objectContaining({ source: "topico-central", target: "indicador" }),
      ]),
    );
    expect(resultado.nodes[2]?.data.bloco).toEqual(blocoInicial("indicadores"));
    expect(comFilho.nodes).toHaveLength(2);
  });
  it("adiciona bloco irmão sob o mesmo pai sem ligar ao nó selecionado", () => {
    const inicial = { nodes: [criarTopicoCentral()], edges: [] };
    const comFilho = novoTopico(inicial, "filho", "topico-central");
    const comIrmao = novoIrmao(comFilho, "filho", "novo-bloco");
    const resultado = editarTopico(comIrmao, "novo-bloco", { bloco: blocoInicial("plano") });
    expect(resultado.edges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ source: "topico-central", target: "filho" }),
        expect.objectContaining({ source: "topico-central", target: "novo-bloco" }),
      ]),
    );
    expect(
      resultado.edges.some((aresta) => aresta.source === "filho" && aresta.target === "novo-bloco"),
    ).toBe(false);
  });
  it("registra configurações válidas sem credenciais para todos os blocos", () => {
    for (const item of bibliotecaStudio)
      expect(blocoStudioSchema.safeParse(blocoInicial(item.tipo)).success).toBe(true);
    expect(
      blocoStudioSchema.safeParse({ tipo: "meta_ads", periodo: 30, accessToken: "segredo" })
        .success,
    ).toBe(false);
    expect(
      blocoStudioSchema.safeParse({ tipo: "indicadores", metrica: "faturamento", periodo: 30 })
        .success,
    ).toBe(false);
    expect(
      blocoStudioSchema.safeParse({
        tipo: "oportunidades",
        status: "open",
        periodo: 30,
        etapaId: "22222222-2222-4222-8222-222222222222",
        semAtualizacaoDias: 7,
      }).success,
    ).toBe(true);
    expect(
      blocoStudioSchema.safeParse({
        tipo: "oportunidades",
        status: "open",
        periodo: 30,
        semAtualizacaoDias: -1,
      }).success,
    ).toBe(false);
  });

  it("preserva tópicos e blocos ao projetar e reconstruir o grafo", () => {
    const origem = {
      nodes: [
        { id: "raiz", position: { x: 0, y: 0 }, data: { label: "Ideia" } },
        {
          id: "dados",
          position: { x: 200, y: 0 },
          data: { label: "CRM", bloco: blocoInicial("indicadores") },
        },
      ],
      edges: [{ source: "raiz", target: "dados" }],
    };
    const validado = mapaParaIaSchema.parse(origem);
    expect(projetarMapa(reconstruirMapa(validado))).toEqual(validado);
  });
  it("preserva estilo e pontos inferiores de uma conexão no Studio", () => {
    const grafo = mapaParaIaSchema.parse({
      nodes: [
        { id: "raiz", position: { x: 0, y: 0 }, data: { label: "Ideia" } },
        {
          id: "bloco",
          position: { x: 200, y: 200 },
          data: { label: "Indicador", bloco: blocoInicial("indicadores") },
        },
      ],
      edges: [
        {
          source: "bloco",
          target: "raiz",
          visual_style: "suave",
          sourceHandle: "saida-inferior-esquerda",
          targetHandle: "entrada-esquerda",
        },
      ],
    });
    expect(projetarMapa(reconstruirMapa(grafo))).toEqual(grafo);
  });

  it("a IA cria, configura e conecta bloco validado sem apagar o tópico antigo", () => {
    const entrada = mapaParaIaSchema.parse({
      nodes: [{ id: "raiz", position: { x: 0, y: 0 }, data: { label: "Ideia" } }],
      edges: [],
    });
    const resultado = executarPlanoMapa(entrada, {
      operacoes: [
        {
          tipo: "criar",
          ref: "novo_crm",
          label: "Oportunidades",
          bloco: { tipo: "oportunidades", status: "open", periodo: 30 },
        },
        { tipo: "conectar", origem: "raiz", destino: "novo_crm" },
      ],
    });
    expect(resultado.grafo.nodes).toHaveLength(2);
    expect(resultado.grafo.nodes[0]?.data.label).toBe("Ideia");
    expect(resultado.grafo.nodes[1]?.data.bloco).toEqual({
      tipo: "oportunidades",
      status: "open",
      periodo: 30,
    });
    expect(resultado.grafo.edges).toHaveLength(1);
  });
});
