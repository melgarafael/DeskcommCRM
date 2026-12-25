"use client";
import { useT } from "@/hooks/i18n/useT";

import { useCallback, useLayoutEffect, useReducer, useRef, useState, type ReactNode } from "react";
import { type EdgeChangeset, type Edge, type NodeChangeset, type Viewport } from "@xyflow/react";
import {
  criarTopicoCentral,
  type GrafoMental,
  type TopicoMental,
} from "@/lib/assistente-gerencial/mapa/estado";
import {
  mapaParaIaSchema,
  projetarMapa,
  reconstruirMapa,
  type MapaParaIa,
} from "@/lib/assistente-gerencial/mapa/projecao";
import {
  conectarTopicos,
  editarTopico,
  novoIrmao,
  novoTopico,
  organizarMapa,
  removerTopico,
} from "@/lib/assistente-gerencial/mapa/operacoes";
import {
  blocoInicial,
  bibliotecaStudio,
  type TipoBlocoStudio,
} from "@/lib/assistente-gerencial/studio/blocos";
import { proximoEstiloConexao, type EstiloConexao } from "@/lib/visual/estilo-conexao";
import { randomId } from "@/lib/random-id";
import type { EspacoStudioEntrada } from "@/lib/assistente-gerencial/studio/espaco-salvo";
import type { SessaoDoEditor } from "../ChatDoEditor";
import { ContextoMapa } from "./MapaContexto";

type HistoricoMapa = {
  atual: GrafoMental;
  anteriores: GrafoMental[];
  proximos: GrafoMental[];
  antesDoArraste: GrafoMental | null;
};
type AcaoMapa =
  | { tipo: "editar"; atualizador: (grafo: GrafoMental) => GrafoMental }
  | { tipo: "nos-transitorios"; alteracoes: NodeChangeset<TopicoMental> }
  | { tipo: "arestas-transitorias"; alteracoes: EdgeChangeset<Edge> }
  | { tipo: "aplicar-ia"; base: MapaParaIa; destino: MapaParaIa }
  | { tipo: "iniciar-arraste" }
  | { tipo: "finalizar-arraste" }
  | { tipo: "desfazer" | "refazer" };

const INICIAL: HistoricoMapa = {
  atual: { nodes: [], edges: [] },
  anteriores: [],
  proximos: [],
  antesDoArraste: null,
};
const LIMITE = 50;
function incluirHistorico(
  historico: HistoricoMapa,
  proximo: GrafoMental,
  anterior = historico.atual,
): HistoricoMapa {
  if (
    proximo === historico.atual ||
    (proximo.nodes === historico.atual.nodes && proximo.edges === historico.atual.edges)
  )
    return historico;
  return {
    atual: proximo,
    anteriores: [...historico.anteriores, anterior].slice(-LIMITE),
    proximos: [],
    antesDoArraste: null,
  };
}

function reduzirMapa(estado: HistoricoMapa, acao: AcaoMapa): HistoricoMapa {
  switch (acao.tipo) {
    case "editar":
      return incluirHistorico(estado, acao.atualizador(estado.atual));
    case "aplicar-ia": {
      if (JSON.stringify(projetarMapa(estado.atual)) !== JSON.stringify(acao.base)) return estado;
      const reconstruido = reconstruirMapa(acao.destino);
      const edges = reconstruido.edges.map((edge) => {
        const anterior = estado.atual.edges.find(
          (item) => item.source === edge.source && item.target === edge.target,
        );
        if (!anterior) return edge;
        return {
          ...edge,
          data: edge.data ?? anterior.data,
          sourceHandle: edge.sourceHandle ?? anterior.sourceHandle,
          targetHandle: edge.targetHandle ?? anterior.targetHandle,
        };
      });
      return incluirHistorico(estado, { ...reconstruido, edges });
    }
    case "nos-transitorios":
      return {
        ...estado,
        atual: { ...estado.atual, nodes: acao.alteracoes.applyTo(estado.atual.nodes) },
      };
    case "arestas-transitorias":
      return {
        ...estado,
        atual: { ...estado.atual, edges: acao.alteracoes.applyTo(estado.atual.edges) },
      };
    case "iniciar-arraste":
      return { ...estado, antesDoArraste: estado.atual };
    case "finalizar-arraste": {
      const anterior = estado.antesDoArraste;
      if (!anterior) return estado;
      const alterou = estado.atual.nodes.some((n) => {
        const antes = anterior.nodes.find((item) => item.id === n.id);
        return antes && (antes.position.x !== n.position.x || antes.position.y !== n.position.y);
      });
      if (!alterou) return { ...estado, antesDoArraste: null };
      return {
        ...estado,
        anteriores: [...estado.anteriores, anterior].slice(-LIMITE),
        proximos: [],
        antesDoArraste: null,
      };
    }
    case "desfazer": {
      if (!estado.anteriores.length) return estado;
      return {
        atual: estado.anteriores[estado.anteriores.length - 1]!,
        anteriores: estado.anteriores.slice(0, -1),
        proximos: [estado.atual, ...estado.proximos].slice(0, LIMITE),
        antesDoArraste: null,
      };
    }
    case "refazer": {
      if (!estado.proximos.length) return estado;
      return {
        atual: estado.proximos[0]!,
        anteriores: [...estado.anteriores, estado.atual].slice(-LIMITE),
        proximos: estado.proximos.slice(1),
        antesDoArraste: null,
      };
    }
  }
}

function novoId() {
  return `topico-${randomId()}`;
}

export type EspacoInicial = (EspacoStudioEntrada & { id: string; updated_at: string }) | null;
function useEstadoMapa(espaco: EspacoInicial, sessao: SessaoDoEditor) {
  const t = useT();
  const traduzirAtual = useRef(t);
  useLayoutEffect(() => {
    traduzirAtual.current = t;
  }, [t]);
  const rotulosTopico = useCallback(
    () => ({
      topico: traduzirAtual.current("Novo tópico"),
      subtopico: traduzirAtual.current("Novo subtópico"),
    }),
    [],
  );
  const [nomeStudio, setNomeStudio] = useState(() => espaco?.name ?? t("Novo espaço"));
  const [idStudio, setIdStudio] = useState(espaco?.id ?? null);
  const [versaoSalva, setVersaoSalva] = useState(espaco?.updated_at ?? null);
  const [assinaturaSalva, setAssinaturaSalva] = useState(() =>
    espaco
      ? JSON.stringify({
          name: espaco.name,
          graph: espaco.graph,
          viewport: espaco.viewport,
          connection_style: espaco.connection_style,
        })
      : null,
  );
  const [flutuante, setFlutuante] = useState(false);
  const [historico, dispatch] = useReducer(reduzirMapa, espaco, (valor): HistoricoMapa =>
    valor ? { ...INICIAL, atual: reconstruirMapa(valor.graph) } : INICIAL,
  );
  const grafoRef = useRef(historico.atual);
  useLayoutEffect(() => {
    grafoRef.current = historico.atual;
  }, [historico.atual]);
  // Revisão síncrona: cobre eventos de edição já despachados, mas ainda não
  // renderizados. A igualdade do JSON sozinha não cobre esse intervalo.
  const revisaoGrafo = useRef(0);
  const [selecionadoId, setSelecionadoId] = useState<string | null>(null);
  const [viewport, setViewport] = useState<Viewport>(espaco?.viewport ?? { x: 0, y: 0, zoom: 1 });
  const [estiloConexao, setEstiloConexao] = useState<EstiloConexao>(
    espaco?.connection_style ?? "angular",
  );
  const editar = useCallback((atualizador: (grafo: GrafoMental) => GrafoMental) => {
    revisaoGrafo.current += 1;
    dispatch({ tipo: "editar", atualizador });
  }, []);

  const iniciarMapa = useCallback(() => {
    editar((grafo) =>
      grafo.nodes.length
        ? grafo
        : { ...grafo, nodes: [criarTopicoCentral(traduzirAtual.current("Ideia central"))] },
    );
    setSelecionadoId("topico-central");
  }, [editar]);
  const adicionarTopico = useCallback(
    (origem?: string, sourceHandle?: string) => {
      const id = novoId();
      editar((grafo) => novoTopico(grafo, id, origem, sourceHandle, rotulosTopico()));
      setSelecionadoId(id);
    },
    [editar, rotulosTopico],
  );
  const adicionarIrmao = useCallback(
    (id: string) => {
      const novo = novoId();
      editar((grafo) => novoIrmao(grafo, id, novo, rotulosTopico()));
      setSelecionadoId(novo);
    },
    [editar, rotulosTopico],
  );
  const adicionarBloco = useCallback(
    (tipo: TipoBlocoStudio, origem?: string, comoIrmao = false, sourceHandle?: string) => {
      const id = novoId();
      const nome = bibliotecaStudio.find((item) => item.tipo === tipo)?.nome ?? "Bloco";
      editar((grafo) => {
        const novo =
          origem && comoIrmao
            ? novoIrmao(grafo, origem, id, rotulosTopico())
            : novoTopico(grafo, id, origem, sourceHandle, rotulosTopico());
        return editarTopico(novo, id, {
          label: traduzirAtual.current(nome),
          bloco: blocoInicial(tipo, traduzirAtual.current("Novo plano de ação")),
        });
      });
      setSelecionadoId(id);
    },
    [editar, rotulosTopico],
  );
  const atualizarTopico = useCallback(
    (id: string, data: Partial<TopicoMental["data"]>) => {
      editar((grafo) => editarTopico(grafo, id, data));
    },
    [editar],
  );
  const excluirTopico = useCallback(
    (id: string) => {
      editar((grafo) => removerTopico(grafo, id));
      setSelecionadoId(null);
    },
    [editar],
  );
  const conectar = useCallback(
    (
      origem: string,
      destino: string,
      sourceHandle?: string | null,
      targetHandle?: string | null,
    ) => {
      editar((grafo) => conectarTopicos(grafo, origem, destino, sourceHandle, targetHandle));
    },
    [editar],
  );
  const alternarEstiloConexoes = useCallback(() => {
    const proximo = proximoEstiloConexao(estiloConexao);
    setEstiloConexao(proximo);
    if (grafoRef.current.edges.length)
      editar((grafo) => ({
        ...grafo,
        edges: grafo.edges.map((edge) => ({
          ...edge,
          data: { ...edge.data, visual_style: proximo },
        })),
      }));
  }, [editar, estiloConexao]);
  const organizar = useCallback(() => editar(organizarMapa), [editar]);
  const aplicarEdicaoIa = useCallback(
    (base: MapaParaIa, destino: MapaParaIa, revisaoBase: number): boolean => {
      if (!mapaParaIaSchema.safeParse(destino).success) return false;
      if (revisaoBase !== revisaoGrafo.current) return false;
      if (JSON.stringify(projetarMapa(grafoRef.current)) !== JSON.stringify(base)) return false;
      revisaoGrafo.current += 1;
      dispatch({ tipo: "aplicar-ia", base, destino });
      setSelecionadoId(null);
      return true;
    },
    [],
  );
  const desfazer = useCallback(() => {
    revisaoGrafo.current += 1;
    dispatch({ tipo: "desfazer" });
    setSelecionadoId(null);
  }, []);
  // Restaurar por uma nova edição apagaria a pilha de refazer. Só desfaça
  // se o topo ainda for exatamente o estado que a IA recebeu.
  function desfazerEdicaoIa(anterior: MapaParaIa): boolean {
    const topo = historico.anteriores.at(-1);
    if (!topo || historico.antesDoArraste) return false;
    if (JSON.stringify(projetarMapa(topo)) !== JSON.stringify(anterior)) return false;
    desfazer();
    return true;
  }
  const refazer = useCallback(() => {
    revisaoGrafo.current += 1;
    dispatch({ tipo: "refazer" });
    setSelecionadoId(null);
  }, []);
  const alterarNos = useCallback((alteracoes: NodeChangeset<TopicoMental>) => {
    // Seleção e medição de dimensões não alteram a projeção enviada à IA.
    if (alteracoes.toArray().some((acao) => acao.type !== "select" && acao.type !== "dimensions"))
      revisaoGrafo.current += 1;
    dispatch({ tipo: "nos-transitorios", alteracoes });
  }, []);
  const alterarArestas = useCallback(
    (alteracoes: EdgeChangeset<Edge>) => {
      if (alteracoes.toArray().some((acao) => acao.type !== "select")) revisaoGrafo.current += 1;
      if (alteracoes.toArray().some((item) => item.type === "remove")) {
        editar((grafo) => ({ ...grafo, edges: alteracoes.applyTo(grafo.edges) }));
      } else dispatch({ tipo: "arestas-transitorias", alteracoes });
    },
    [editar],
  );

  return {
    idStudio,
    setIdStudio,
    versaoSalva,
    setVersaoSalva,
    nomeStudio,
    setNomeStudio,
    sessao,
    assinaturaSalva,
    marcarSalvo: setAssinaturaSalva,
    flutuante,
    setFlutuante,
    nodes: historico.atual.nodes,
    edges: historico.atual.edges,
    viewport,
    setViewport,
    selecionadoId,
    setSelecionadoId,
    revisaoGrafo,
    estiloConexao,
    iniciarMapa,
    adicionarTopico,
    adicionarIrmao,
    adicionarBloco,
    atualizarTopico,
    excluirTopico,
    conectar,
    alternarEstiloConexoes,
    organizar,
    desfazer,
    refazer,
    alterarNos,
    alterarArestas,
    aplicarEdicaoIa,
    desfazerEdicaoIa,
    iniciarArraste: () => {
      revisaoGrafo.current += 1;
      dispatch({ tipo: "iniciar-arraste" as const });
    },
    finalizarArraste: () => dispatch({ tipo: "finalizar-arraste" as const }),
    podeDesfazer: historico.anteriores.length > 0,
    podeRefazer: historico.proximos.length > 0,
  };
}

export type EstadoMapa = ReturnType<typeof useEstadoMapa>;

export function MapaSessaoProvider({
  children,
  espaco,
  sessao,
}: {
  children: ReactNode;
  espaco: EspacoInicial;
  sessao: SessaoDoEditor;
}) {
  const estado = useEstadoMapa(espaco, sessao);
  return <ContextoMapa.Provider value={estado}>{children}</ContextoMapa.Provider>;
}

export { useMapaSessao } from "./MapaContexto";
