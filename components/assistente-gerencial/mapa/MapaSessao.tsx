"use client";
import { useT } from "@/hooks/i18n/useT";

import { useCallback, useLayoutEffect, useReducer, useRef, useState, type ReactNode } from "react";
import {
  applyEdgeChanges,
  applyNodeChanges,
  type EdgeChange,
  type NodeChange,
  type Viewport,
} from "@xyflow/react";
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
import { ContextoMapa } from "./MapaContexto";

type HistoricoMapa = {
  atual: GrafoMental;
  anteriores: GrafoMental[];
  proximos: GrafoMental[];
  antesDoArraste: GrafoMental | null;
};
type AcaoMapa =
  | { tipo: "carregar"; grafo: GrafoMental }
  | { tipo: "editar"; atualizador: (grafo: GrafoMental) => GrafoMental }
  | { tipo: "nos-transitorios"; alteracoes: NodeChange<TopicoMental>[] }
  | { tipo: "arestas-transitorias"; alteracoes: EdgeChange[] }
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
    case "carregar":
      return { atual: acao.grafo, anteriores: [], proximos: [], antesDoArraste: null };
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
        atual: { ...estado.atual, nodes: applyNodeChanges(acao.alteracoes, estado.atual.nodes) },
      };
    case "arestas-transitorias":
      return {
        ...estado,
        atual: { ...estado.atual, edges: applyEdgeChanges(acao.alteracoes, estado.atual.edges) },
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

function useEstadoMapa() {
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
  // Um único canvas sempre ativo. Só a camada do chat troca entre 3 apresentações.
  const [nomeStudio, setNomeStudio] = useState(() => t("Novo espaço"));
  const [idStudio, setIdStudio] = useState<string | null>(null);
  const [versaoSalva, setVersaoSalva] = useState<string | null>(null);
  const [assinaturaSalva, setAssinaturaSalva] = useState<string | null>(null);
  const [modoConversa, setModoConversa] = useState<"sobreposta" | "oculta" | "flutuante">(
    "sobreposta",
  );
  const [ladoJanela, setLadoJanela] = useState<"esquerda" | "direita">("direita");
  const [janelaGerencialAberta, setJanelaGerencialAberta] = useState(false);
  const [historico, dispatch] = useReducer(reduzirMapa, INICIAL);
  const grafoRef = useRef(historico.atual);
  useLayoutEffect(() => {
    grafoRef.current = historico.atual;
  }, [historico.atual]);
  // Revisão síncrona: cobre eventos de edição já despachados, mas ainda não
  // renderizados. A igualdade do JSON sozinha não cobre esse intervalo.
  const revisaoGrafo = useRef(0);
  const [selecionadoId, setSelecionadoId] = useState<string | null>(null);
  const [viewport, setViewport] = useState<Viewport>({ x: 0, y: 0, zoom: 1 });
  const [estiloConexao, setEstiloConexao] = useState<EstiloConexao>("angular");
  const carregarEspaco = useCallback((id: string | null, dados?: EspacoStudioEntrada & { updated_at: string }) => {
    revisaoGrafo.current += 1;
    dispatch({
      tipo: "carregar",
      grafo: dados ? reconstruirMapa(dados.graph) : { nodes: [], edges: [] },
    });
    setIdStudio(id);
    setVersaoSalva(dados?.updated_at ?? null);
    setNomeStudio(dados?.name ?? traduzirAtual.current("Novo espaço"));
    setViewport(dados?.viewport ?? { x: 0, y: 0, zoom: 1 });
    setEstiloConexao(dados?.connection_style ?? "angular");
    setAssinaturaSalva(
      dados
        ? JSON.stringify({
            name: dados.name,
            graph: dados.graph,
            viewport: dados.viewport,
            connection_style: dados.connection_style,
          })
        : null,
    );
    setSelecionadoId(null);
  }, []);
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
  const refazer = useCallback(() => {
    revisaoGrafo.current += 1;
    dispatch({ tipo: "refazer" });
    setSelecionadoId(null);
  }, []);
  const alterarNos = useCallback((alteracoes: NodeChange<TopicoMental>[]) => {
    // Seleção e medição de dimensões não alteram a projeção enviada à IA.
    if (alteracoes.some((acao) => acao.type !== "select" && acao.type !== "dimensions"))
      revisaoGrafo.current += 1;
    dispatch({ tipo: "nos-transitorios", alteracoes });
  }, []);
  const alterarArestas = useCallback(
    (alteracoes: EdgeChange[]) => {
      if (alteracoes.some((acao) => acao.type !== "select")) revisaoGrafo.current += 1;
      if (alteracoes.some((item) => item.type === "remove")) {
        editar((grafo) => ({ ...grafo, edges: applyEdgeChanges(alteracoes, grafo.edges) }));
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
    carregarEspaco,
    assinaturaSalva,
    marcarSalvo: setAssinaturaSalva,
    modoConversa,
    setModoConversa,
    ladoJanela,
    setLadoJanela,
    janelaGerencialAberta,
    setJanelaGerencialAberta,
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

/** Estado do canvas no AppShell; os espaços salvos são carregados explicitamente. */
export function MapaSessaoProvider({ children }: { children: ReactNode }) {
  const estado = useEstadoMapa();
  return <ContextoMapa.Provider value={estado}>{children}</ContextoMapa.Provider>;
}

export { useMapaSessao } from "./MapaContexto";
