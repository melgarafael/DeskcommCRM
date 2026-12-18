"use client";

import { ChatDoEditor, type SessaoDoEditor } from "@/components/assistente-gerencial/ChatDoEditor";

import { useCallback, useMemo, useRef, useState } from "react";
import {
  Background,
  Controls,
  ReactFlow,
  ReactFlowProvider,
  ConnectionLineType,
  addEdge,
  useNodesState,
  useEdgesState,
  useReactFlow,
  type Connection,
  type EdgeMouseHandler,
  type NodeMouseHandler,
  type NodeTypes,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";

import { estimateNodeSize, layoutFlowGraph, LAYOUT_NODE_WIDTH } from "@/lib/followup/auto-layout";
// #5464 — onde o primeiro nó nasce e como o enquadramento o põe na tela.
import { ENQUADRAMENTO, posicaoInicialDoNo } from "@/lib/followup/posicao-inicial-do-no";
import { semAresta, semArestasDoNo, semNo } from "@/lib/followup/excluir-do-grafo";
import {
  toReactFlow,
  fromReactFlow,
  graphsEqual,
  toFlowNode,
  type RFNode,
  type RFEdge,
  type RFNodeData,
} from "@/lib/followup/graph-mappers";
import { conditionLabel } from "@/lib/followup/edge-condition-options";
import { nextSequenceId } from "@/lib/followup/next-sequence-id";
import {
  branchIdForCondition,
  conditionForBranch,
  nodeBranches,
  type FlowEdge,
  type FlowGraph,
  type NodeType,
} from "@/lib/followup/graph-schema";
import { rotuloDoRamo } from "@/lib/followup/rotulo-do-ramo";
import { useFollowupFlow, type FollowupFlowDetailRow } from "@/hooks/followup/useFollowupFlow";
import { useT } from "@/hooks/i18n/useT";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { Plus } from "@/lib/ui/icons";
import { NodeConfigPanel } from "./NodeConfigPanel";
import { EdgeConfigPanel } from "./EdgeConfigPanel";
import { EtapasDoFluxoProvider, useEtapasDoFluxo } from "./EtapasDoFluxo";
import { NodePalette } from "./NodePalette";
import { PublishBar } from "./PublishBar";
import { PainelDoCanvas } from "@/components/visual/PainelDoCanvas";
import { LinhaConexaoCanvas } from "@/components/visual/LinhaConexaoCanvas";
import { useAreaDoDesenho } from "@/components/visual/useAreaDoDesenho";
import { useEstiloConexao } from "@/components/visual/useEstiloConexao";
import { visualDaConexao } from "@/lib/visual/estilo-conexao";
import { CAMADAS_DO_CANVAS } from "@/lib/visual/camadas-do-canvas";
import { NODE_VISUALS, configPadraoDaAcao } from "./nodes/nodeVisuals";
import { barraCanvasPosicao, paletaCanvasPosicao } from "@/lib/visual/painel-canvas";
import { TriggerNode } from "./nodes/TriggerNode";
import { WaitNode } from "./nodes/WaitNode";
import { ConditionNode } from "./nodes/ConditionNode";
import { ClassifyNode } from "./nodes/ClassifyNode";
import { MatchReplyNode } from "./nodes/MatchReplyNode";
import { RepeatNode } from "./nodes/RepeatNode";
import { ActionNode } from "./nodes/ActionNode";
import { EndNode } from "./nodes/EndNode";
import { CollectNode } from "./nodes/CollectNode";
import { InternalTaskNode } from "./nodes/InternalTaskNode";
import { MoveLeadNode } from "./nodes/MoveLeadNode";
import { EditLeadTagNode } from "./nodes/EditLeadTagNode";
import { SkillNode } from "./nodes/SkillNode";

const EMPTY_GRAPH: FlowGraph = { nodes: [], edges: [] };
const DND_MIME = "application/x-followup-node-type";

// Defined outside the component — React Flow warns (and re-mounts nodes) if
// nodeTypes is a fresh object every render.
const nodeTypes: NodeTypes = {
  trigger: TriggerNode,
  wait: WaitNode,
  condition: ConditionNode,
  ai_classify: ClassifyNode,
  match_reply: MatchReplyNode,
  repeat: RepeatNode,
  action: ActionNode,
  // `internal_task` estava na paleta, no schema, no publish e no motor — e não
  // aqui (#1540): o React Flow caía no fallback da caixa desconhecida, sem
  // rótulo e sem formulário. Completar o nó é esta linha mais o formulário do
  // painel (`forms/InternalTaskForm`).
  internal_task: InternalTaskNode,
  // #2065 — as duas caixas novas da issue: sem estas linhas o React Flow cai
  // no fallback da caixa desconhecida (o mesmo defeito do #1540 medido ali em
  // cima), sem rótulo e sem formulário.
  move_lead: MoveLeadNode,
  edit_lead_tag: EditLeadTagNode,
  end: EndNode,
  collect: CollectNode,
  skill: SkillNode,
};

interface Props {
  sessaoIA?: SessaoDoEditor;
  flowId: string;
  initialData: FollowupFlowDetailRow;
}

function FlowCanvasInner({ flowId, initialData, sessaoIA }: Props) {
  const t = useT();
  const { nomes } = useEtapasDoFluxo();
  const { data: flow } = useFollowupFlow(flowId, { initialData });
  // `initial` seeds React Flow state ONCE on mount — it must NOT react to
  // `flow` changing on every refetch (that would clobber in-progress edits).
  const initial = useMemo(
    () => toReactFlow(initialData.draft_graph ?? EMPTY_GRAPH),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const [nodes, setNodes, onNodesChange] = useNodesState<RFNode>(initial.nodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState<RFEdge>(initial.edges);
  const [estiloConexao, alternarEstiloConexoes] = useEstiloConexao();
  const [versaoSalva, setVersaoSalva] = useState(initialData.updated_at);
  const [savedGraph, setSavedGraph] = useState<FlowGraph>(initialData.draft_graph ?? EMPTY_GRAPH);
  // As configurações do GRAFO (palavras-gatilho, teto de tentativas, prazo do
  // roteiro) não vivem em nó nenhum: sem este estado, salvar o rascunho as
  // apagava — `fromReactFlow` só conhece nós e arestas.
  const [settings, setSettings] = useState<FlowGraph["settings"]>(initialData.draft_graph?.settings);
  const surface = initialData.surface ?? "followup";
  // Continue after the largest persisted suffix. Starting again at 1 makes a
  // newly-created node/edge reuse an existing React Flow key and visually
  // replace a connection in older drafts.
  const nextId = useRef(nextSequenceId(initial.nodes.map((node) => node.id)));
  const nextEdgeId = useRef(nextSequenceId(initial.edges.map((edge) => edge.id)));
  const { screenToFlowPosition, fitView } = useReactFlow();
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const { editor, area: canvasRef } = useAreaDoDesenho(selectedNodeId, ENQUADRAMENTO);

  const liveGraph = useMemo(() => {
    const base = fromReactFlow(nodes, edges);
    return settings ? { ...base, settings } : base;
  }, [nodes, edges, settings]);
  const dirty = useMemo(() => !graphsEqual(liveGraph, savedGraph), [liveGraph, savedGraph]);

  const markNodeErrors = useCallback(
    (errorsByNode: Record<string, string[]>) => {
      setNodes((nds) => nds.map((n) => ({ ...n, data: { ...n.data, errors: errorsByNode[n.id] } })));
    },
    [setNodes],
  );
  const clearNodeErrors = useCallback(() => {
    setNodes((nds) => nds.map((n) => (n.data.errors ? { ...n, data: { ...n.data, errors: undefined } } : n)));
  }, [setNodes]);

  // Node and edge selection are mutually exclusive — opening one panel closes the other's.
  const onNodeClick = useCallback<NodeMouseHandler<RFNode>>((_, node) => {
    setSelectedNodeId(node.id);
    setSelectedEdgeId(null);
  }, []);
  const onEdgeClick = useCallback<EdgeMouseHandler<RFEdge>>((_, edge) => {
    setSelectedEdgeId(edge.id);
    setSelectedNodeId(null);
  }, []);
  const onPaneClick = useCallback(() => {
    setSelectedNodeId(null);
    setSelectedEdgeId(null);
  }, []);

  const updateNodeData = useCallback(
    (id: string, patch: Partial<RFNodeData>) => {
      setNodes((nds) => nds.map((n) => (n.id === id ? { ...n, data: { ...n.data, ...patch } } : n)));
    },
    [setNodes],
  );
  const updateEdgeCondition = useCallback(
    (id: string, condition: FlowEdge["condition"]) => {
      setEdges((eds) =>
        eds.map((e) => (e.id === id ? { ...e, data: { ...e.data, priority: e.data?.priority ?? 0, condition } } : e)),
      );
    },
    [setEdges],
  );

  const selectedNode = nodes.find((n) => n.id === selectedNodeId) ?? null;
  const selectedEdge = edges.find((e) => e.id === selectedEdgeId) ?? null;
  const selectedEdgeSource = selectedEdge ? (nodes.find((n) => n.id === selectedEdge.source) ?? null) : null;
  const selectedEdgeTarget = selectedEdge ? (nodes.find((n) => n.id === selectedEdge.target) ?? null) : null;

  // Wire label: derived at render time from `data.condition`, never persisted on the edge
  // itself — `condition` alone stays the source of truth the mapper round-trips.
  // Num nó que ramifica o texto vem do RAMO (o rótulo que o usuário leu na
  // bolinha de onde arrastou), não da condição crua: `conditionLabel` sozinho
  // mostraria o id do ramo, que não é palavra nenhuma para quem não programa.
  const edgesForRender = useMemo(
    () =>
      edges.map((e) => {
        const condition = e.data?.condition ?? { type: "always" as const };
        const source = nodes.find((n) => n.id === e.source);
        const branch = source
          ? nodeBranches(toFlowNode(source)).find(
              (b) => b.id === branchIdForCondition(toFlowNode(source), condition),
            )
          : undefined;
        return {
          ...e,
          ...visualDaConexao(estiloConexao),
          label: branch ? t(rotuloDoRamo(branch, nomes)) : t(conditionLabel(condition)),
          selected: e.id === selectedEdgeId,
        };
      }),
    [edges, nodes, selectedEdgeId, t, nomes, estiloConexao],
  );

  // Os nós «Lembrete interno» que a regra «tarefa criada por este fluxo» pode
  // escolher (#5345). O rótulo do nó quando a pessoa o renomeou; senão o título
  // da tarefa, que é o que ela reconhece na lista de tarefas.
  const tarefasDoFluxo = useMemo(
    () =>
      nodes
        .filter((n) => n.type === "internal_task")
        .map((n) => ({
          id: n.id,
          nome:
            n.data.label !== NODE_VISUALS.internal_task.defaultLabel
              ? n.data.label
              : (n.data.config as { titulo?: string }).titulo || n.data.label,
        })),
    [nodes],
  );

  // Quais saídas do nó selecionado já têm aresta. Quem sabe isso é o canvas —
  // o formulário não vê o grafo, e sem esse dado ele trocaria o modo do nó
  // deixando ligações órfãs sem conseguir dizer quantas.
  const ramosLigadosDoSelecionado = useMemo(() => {
    if (!selectedNode) return [];
    const source = toFlowNode(selectedNode);
    return edges
      .filter((e) => e.source === selectedNode.id)
      .map((e) => branchIdForCondition(source, e.data?.condition ?? { type: "always" }))
      .filter((id): id is string => id !== null);
  }, [selectedNode, edges]);

  const onConnect = useCallback(
    (connection: Connection) => {
      // A bolinha de onde o usuário arrastou É a saída escolhida: o React Flow
      // devolve o id do ramo em `sourceHandle`. Antes a aresta nascia sempre
      // `always` e o usuário tinha que ir ao painel dizer de novo, de qual regra
      // ela saía — o que, com uma bolinha só, era impossível de expressar.
      const source = nodes.find((n) => n.id === connection.source);
      const fromBranch =
        source && connection.sourceHandle
          ? conditionForBranch(toFlowNode(source), connection.sourceHandle)
          : null;
      const newEdge: RFEdge = {
        id: `edge-${nextEdgeId.current++}`,
        source: connection.source,
        target: connection.target,
        sourceHandle: connection.sourceHandle,
        targetHandle: connection.targetHandle,
        data: { priority: 0, condition: fromBranch ?? { type: "always" } },
      };
      setEdges((eds) => addEdge(newEdge, eds));
    },
    [setEdges, nodes],
  );

  // O nó de ação nasce com o padrão do gatilho do fluxo. O callback depende só
  // do `kind` (string), não do objeto `trigger_config`, que é novo a cada refetch.
  const triggerKindRaw = flow?.trigger_config?.kind;
  const triggerKind = typeof triggerKindRaw === "string" ? triggerKindRaw : undefined;

  const addNodeAt = useCallback(
    (type: NodeType, position: { x: number; y: number }) => {
      const visual = NODE_VISUALS[type];
      const id = `${type}-${nextId.current++}`;
      const config = type === "action" ? configPadraoDaAcao(triggerKind) : visual.defaultConfig();
      const newNode: RFNode = {
        id,
        type,
        position,
        data: { label: t(visual.defaultLabel), config },
      };
      setNodes((nds) => nds.concat(newNode));
    },
    [setNodes, t, triggerKind],
  );

  const onPaletteAdd = useCallback(
    (type: NodeType) => {
      const area = canvasRef.current;
      if (!area) return;
      const bounds = area.getBoundingClientRect();
      const ponto = posicaoInicialDoNo(nodes.length, { largura: bounds.width, altura: bounds.height });
      addNodeAt(type, screenToFlowPosition({ x: bounds.left + ponto.x, y: bounds.top + ponto.y }));
    },
    [nodes.length, addNodeAt, screenToFlowPosition, canvasRef],
  );

  const deleteNode = useCallback(
    (id: string) => {
      setNodes((nds) => semNo(nds, id));
      setEdges((eds) => semArestasDoNo(eds, id));
      setSelectedNodeId((cur) => (cur === id ? null : cur));
    },
    [setNodes, setEdges],
  );

  const deleteEdge = useCallback(
    (id: string) => {
      setEdges((eds) => semAresta(eds, id));
      setSelectedEdgeId((cur) => (cur === id ? null : cur));
    },
    [setEdges],
  );

  const onDeleteSelection = useCallback(() => {
    if (selectedNodeId) deleteNode(selectedNodeId);
    else if (selectedEdgeId) deleteEdge(selectedEdgeId);
  }, [selectedNodeId, selectedEdgeId, deleteNode, deleteEdge]);

  const onAutoFit = useCallback(() => {
    if (nodes.length === 0) return;
    const sizes = new Map<string, { width: number; height: number }>();
    for (const n of nodes) {
      sizes.set(n.id, {
        width: n.measured?.width ?? LAYOUT_NODE_WIDTH,
        height: n.measured?.height ?? estimateNodeSize(toFlowNode(n)).height,
      });
    }
    const laid = layoutFlowGraph(liveGraph, sizes, nomes);
    const pos = new Map(laid.nodes.map((n) => [n.id, n.position]));
    setNodes((nds) =>
      nds.map((n) => {
        const p = pos.get(n.id);
        return p ? { ...n, position: p } : n;
      }),
    );
    window.setTimeout(() => {
      void fitView({ ...ENQUADRAMENTO, duration: 200 });
    }, 0);
  }, [nodes, liveGraph, nomes, setNodes, fitView]);

  const onDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
  }, []);

  const onDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      const type = e.dataTransfer.getData(DND_MIME) as NodeType | "";
      if (!type) return;
      const position = screenToFlowPosition({ x: e.clientX, y: e.clientY });
      addNodeAt(type, position);
    },
    [screenToFlowPosition, addNodeAt],
  );

  return (
    <div ref={editor} className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
      {flow && (
        <div className={`pointer-events-none z-30 ${barraCanvasPosicao}`}>
          <div className="pointer-events-auto">
            <PublishBar
              flowId={flowId}
              flow={flow}
              graph={liveGraph}
              dirty={dirty}
              selection={selectedNode ? "node" : selectedEdge ? "edge" : null}
              onDeleteSelection={onDeleteSelection}
              versaoDoGrafo={sessaoIA ? (graphsEqual(flow.draft_graph ?? EMPTY_GRAPH, savedGraph) ? flow.updated_at : versaoSalva) : undefined}
              onSaved={(grafo, versao) => { setSavedGraph(grafo); if (versao) setVersaoSalva(versao); }}
              onPublishErrors={markNodeErrors}
              onPublishSuccess={clearNodeErrors}
              onAutoFit={onAutoFit}
              canAutoFit={nodes.length > 0}
              estiloConexao={estiloConexao}
              onAlternarEstiloConexao={alternarEstiloConexoes}
            />
          </div>
        </div>
      )}
      {/* Abaixo de `lg` a paleta fixa de 224px não cabe do lado do canvas —
          vira um drawer, disparado por este botão flutuante. */}
      <Sheet open={paletteOpen} onOpenChange={setPaletteOpen}>
        <SheetContent side="left" className="w-72 max-w-[85vw] gap-0 p-0 lg:hidden">
          <SheetTitle className="sr-only">{t("Adicionar nó")}</SheetTitle>
          <NodePalette
            variant="mobile"
            surface={surface}
            onAdd={(type) => {
              onPaletteAdd(type);
              setPaletteOpen(false);
            }}
          />
        </SheetContent>
      </Sheet>

      <div className="relative min-h-0 flex-1">
        <div data-paleta-do-canvas className={`pointer-events-none z-20 hidden lg:block ${paletaCanvasPosicao}`}>
          <div className="pointer-events-auto">
            <NodePalette onAdd={onPaletteAdd} surface={surface} />
          </div>
        </div>
        <div ref={canvasRef} className={`absolute inset-0 lg:left-60 xl:left-64 ${selectedNode || selectedEdge ? "lg:right-[clamp(19rem,30vw,26rem)]" : ""}`} data-testid="flow-canvas" onDragOver={onDragOver} onDrop={onDrop}>
          <ReactFlow
            className="canvas-conexoes-compartilhadas"
            {...CAMADAS_DO_CANVAS}
            nodes={nodes}
            edges={edgesForRender}
            nodeTypes={nodeTypes}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            onNodeClick={onNodeClick}
            onEdgeClick={onEdgeClick}
            onPaneClick={onPaneClick}
            defaultEdgeOptions={{ type: "smoothstep" }}
            connectionLineType={ConnectionLineType.SmoothStep}
            connectionLineComponent={(props) => <LinhaConexaoCanvas {...props} estilo={estiloConexao} />}
            // Enquadrar só o que já existia ao abrir. Num fluxo vazio o XYFlow
            // guarda o enquadramento para quando o PRIMEIRO nó for medido — e
            // enquadrar um nó só é ampliá-lo ao zoom máximo (2x): quem acabou de
            // criar o fluxo clica em "Gatilho" e a tela salta para 200%, com os
            // nós seguintes nascendo fora da vista (medido no trace do e2e
            // followup-cartoes: scale 1 → 2 logo após o primeiro clique).
            fitView={initial.nodes.length > 0}
            fitViewOptions={ENQUADRAMENTO}
          >
            <Background />
            <Controls fitViewOptions={ENQUADRAMENTO} position="bottom-left" showInteractive className="[@media(max-height:480px)]:flex-row!" />
          </ReactFlow>
        </div>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="absolute bottom-4 right-4 z-10 bg-surface shadow-xs lg:hidden"
          onClick={() => setPaletteOpen(true)}
        >
          <Plus size={14} aria-hidden /> {t("Adicionar nó")}
        </Button>

        {sessaoIA && surface === "followup" && (
          // A barra mora à direita dos Controls do canto inferior esquerdo: o
          // recuo é a borda do canvas (0, lg:15rem, xl:16rem) mais margem (15px),
          // botão (26px; 44px ao toque) e folga, já descontado o px-11/sm:px-5
          // da barra. Em janela baixa os Controls deitam em linha e a barra sobe.
          <div className={`pointer-events-none absolute inset-y-0 right-0 left-7 sm:left-13 lg:left-[calc(15rem+3.25rem)] xl:left-[calc(16rem+3.25rem)] [@media(max-height:480px)]:bottom-12 ${selectedNode || selectedEdge ? "lg:right-[clamp(19rem,30vw,26rem)]" : ""}`}>
            <ChatDoEditor
              key={`${sessaoIA.organizacao}:${sessaoIA.usuario}:${flowId}`} sessao={sessaoIA}
              superficie="followup" id={flowId} rascunho={liveGraph} iguais={graphsEqual}
              aplicar={(graph) => {
                const proximo = toReactFlow(graph);
                setNodes(proximo.nodes); setEdges(proximo.edges); setSettings(graph.settings);
                setSelectedNodeId(null); setSelectedEdgeId(null);
              }}
            />
          </div>
        )}

      {/* Com o canvas ocupando a página inteira, os formulários precisam
          flutuar SOBRE ele: como irmãos no fluxo normal ficariam fora da tela.
          Em mobile, mantemos o bottom sheet com scroll e botão de fechar. */}
        {selectedNode && (
          <PainelDoCanvas data-testid="node-config-sheet" lado="direita" aoFechar={() => setSelectedNodeId(null)}>
              <NodeConfigPanel
                key={selectedNode.id}
                node={selectedNode}
                onChange={(patch) => updateNodeData(selectedNode.id, patch)}
                onDelete={() => deleteNode(selectedNode.id)}
                ramosLigados={ramosLigadosDoSelecionado}
                tarefasDoFluxo={tarefasDoFluxo}
                surface={surface}
                flowId={flowId}
                settings={settings}
                onSettingsChange={setSettings}
              />
          </PainelDoCanvas>
        )}

        {selectedEdge && (
          <PainelDoCanvas data-testid="edge-config-sheet" lado="direita" aoFechar={() => setSelectedEdgeId(null)}>
              <EdgeConfigPanel
                key={selectedEdge.id}
                sourceNode={selectedEdgeSource ? toFlowNode(selectedEdgeSource) : undefined}
                targetNode={selectedEdgeTarget ? toFlowNode(selectedEdgeTarget) : undefined}
                condition={selectedEdge.data?.condition ?? { type: "always" }}
                onChange={(condition) => updateEdgeCondition(selectedEdge.id, condition)}
                onDelete={() => deleteEdge(selectedEdge.id)}
              />
          </PainelDoCanvas>
        )}
      </div>
    </div>
  );
}

export function FlowCanvas(props: Props) {
  return (
    <ReactFlowProvider>
      <EtapasDoFluxoProvider>
        <FlowCanvasInner {...props} />
      </EtapasDoFluxoProvider>
    </ReactFlowProvider>
  );
}
