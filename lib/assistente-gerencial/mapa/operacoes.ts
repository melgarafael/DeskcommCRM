import type { Edge } from "@xyflow/react";
import type { GrafoMental, TopicoMental } from "./estado";

type RotulosTopico = { topico: string; subtopico: string };
const ROTULOS_PADRAO: RotulosTopico = { topico: "Novo tópico", subtopico: "Novo subtópico" };

const DISTANCIA_HORIZONTAL = 290;
const DISTANCIA_VERTICAL = 135;

function ligacao(origem: string, destino: string, sourceHandle?: string): Edge {
  return {
    id: `mapa-${origem}-${destino}`,
    source: origem,
    target: destino,
    ...(sourceHandle ? { sourceHandle } : {}),
    type: "smoothstep",
  };
}

/** Apenas retorna alterações; nunca muta objetos atuais do React Flow. */
export function novoTopico(
  grafo: GrafoMental,
  id: string,
  origem?: string,
  sourceHandle?: string,
  rotulos: RotulosTopico = ROTULOS_PADRAO,
): GrafoMental {
  if (grafo.nodes.some((no) => no.id === id)) return grafo;
  const pai = grafo.nodes.find((no) => no.id === origem);
  const irmaos = pai
    ? grafo.edges.filter((aresta) => aresta.source === pai.id).length
    : grafo.nodes.length;
  const posicao = pai
    ? { x: pai.position.x + DISTANCIA_HORIZONTAL, y: pai.position.y + irmaos * DISTANCIA_VERTICAL }
    : { x: 300, y: 200 + irmaos * DISTANCIA_VERTICAL };
  const node: TopicoMental = {
    id,
    type: "topico",
    position: posicao,
    data: { label: pai ? rotulos.subtopico : rotulos.topico },
  };
  return {
    nodes: [...grafo.nodes, node],
    edges: pai ? [...grafo.edges, ligacao(pai.id, id, sourceHandle)] : grafo.edges,
  };
}

export function novoIrmao(
  grafo: GrafoMental,
  selecionado: string,
  id: string,
  rotulos: RotulosTopico = ROTULOS_PADRAO,
): GrafoMental {
  const no = grafo.nodes.find((item) => item.id === selecionado);
  if (!no) return grafo;
  const pai = grafo.edges.find((aresta) => aresta.target === selecionado)?.source;
  if (pai) return novoTopico(grafo, id, pai, undefined, rotulos);
  if (grafo.nodes.some((item) => item.id === id)) return grafo;
  return {
    nodes: [
      ...grafo.nodes,
      {
        id,
        type: "topico",
        data: { label: rotulos.topico },
        position: { x: no.position.x, y: no.position.y + DISTANCIA_VERTICAL },
      },
    ],
    edges: grafo.edges,
  };
}

export function conectarTopicos(
  grafo: GrafoMental,
  origem: string,
  destino: string,
  sourceHandle?: string | null,
  targetHandle?: string | null,
): GrafoMental {
  if (
    origem === destino ||
    !grafo.nodes.some((n) => n.id === origem) ||
    !grafo.nodes.some((n) => n.id === destino)
  )
    return grafo;
  if (grafo.edges.some((e) => e.source === origem && e.target === destino)) return grafo;
  return {
    ...grafo,
    edges: [
      ...grafo.edges,
      {
        ...ligacao(origem, destino),
        ...(sourceHandle ? { sourceHandle } : {}),
        ...(targetHandle ? { targetHandle } : {}),
      },
    ],
  };
}

export function editarTopico(
  grafo: GrafoMental,
  id: string,
  valores: Partial<TopicoMental["data"]>,
): GrafoMental {
  const atual = grafo.nodes.find((n) => n.id === id);
  if (
    !atual ||
    Object.entries(valores).every(
      ([chave, valor]) => atual.data[chave as keyof typeof atual.data] === valor,
    )
  )
    return grafo;
  return {
    ...grafo,
    nodes: grafo.nodes.map((n) => (n.id === id ? { ...n, data: { ...n.data, ...valores } } : n)),
  };
}

export function removerTopico(grafo: GrafoMental, id: string): GrafoMental {
  if (!grafo.nodes.some((n) => n.id === id)) return grafo;
  return {
    nodes: grafo.nodes.filter((n) => n.id !== id),
    edges: grafo.edges.filter((e) => e.source !== id && e.target !== id),
  };
}

/** Reorganiza árvores e conexões sem apagar dados ou mudar os IDs. */
export function organizarMapa(grafo: GrafoMental): GrafoMental {
  if (grafo.nodes.length < 2) return grafo;
  const descendentes = new Map<string, string[]>();
  const entradas = new Set<string>();
  for (const aresta of grafo.edges) {
    if (
      !grafo.nodes.some((n) => n.id === aresta.source) ||
      !grafo.nodes.some((n) => n.id === aresta.target)
    )
      continue;
    descendentes.set(aresta.source, [...(descendentes.get(aresta.source) ?? []), aresta.target]);
    entradas.add(aresta.target);
  }
  const usados = new Set<string>();
  const posicoes = new Map<string, { x: number; y: number }>();
  let indiceVertical = 0;

  function visitar(id: string, nivel: number): number {
    if (usados.has(id)) return posicoes.get(id)?.y ?? indiceVertical * DISTANCIA_VERTICAL;
    usados.add(id);
    const filhos = (descendentes.get(id) ?? []).filter((filho) => !usados.has(filho));
    const alturas = filhos.map((filho) => visitar(filho, nivel + 1));
    const y = alturas.length
      ? (alturas[0]! + alturas[alturas.length - 1]!) / 2
      : indiceVertical++ * DISTANCIA_VERTICAL;
    posicoes.set(id, { x: 120 + nivel * DISTANCIA_HORIZONTAL, y: 100 + y });
    return y;
  }
  grafo.nodes.filter((no) => !entradas.has(no.id)).forEach((no) => visitar(no.id, 0));
  grafo.nodes.forEach((no) => visitar(no.id, 0)); // inclui grafos com ciclos manuais
  const nodes = grafo.nodes.map((no) => ({ ...no, position: posicoes.get(no.id) ?? no.position }));
  if (
    nodes.every(
      (no, indice) =>
        no.position.x === grafo.nodes[indice]?.position.x &&
        no.position.y === grafo.nodes[indice]?.position.y,
    )
  )
    return grafo;
  return { ...grafo, nodes };
}
