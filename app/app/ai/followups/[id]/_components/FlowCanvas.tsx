"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import {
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
import { useSobreposicaoDoFollowup } from "@/components/assistente-gerencial/useSobreposicaoDoFollowup";
import { AssistenteDoFollowup } from "@/components/assistente-gerencial/AssistenteDoFollowup";
import { useCapacidadesLigadas } from "@/hooks/auth/AuthProvider";
import { useJanelaAssistenteCanvas } from "@/components/assistente-gerencial/useJanelaAssistenteCanvas";
import { AssistenteCanvasDecoracao } from "@/components/assistente-gerencial/AssistenteCanvasDecoracao";
import { PainelDoCanvas } from "@/components/visual/PainelDoCanvas";
import { LinhaConexaoCanvas } from "@/components/visual/LinhaConexaoCanvas";
import { proximoEstiloConexao, visualDaConexao, type EstiloConexao } from "@/lib/visual/estilo-conexao";
import { NODE_VISUALS, configPadraoDaAcao } from "./nodes/nodeVisuals";
import { barraCanvasPosicao, ladoDoPainelCanvas, paletaCanvasPosicao } from "@/lib/visual/painel-canvas";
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
  flowId: string;
  initialData: FollowupFlowDetailRow;
}

function FlowCanvasInner({ flowId, initialData }: Props) {
  const comAssistente = useCapacidadesLigadas().includes("assistente_do_crm");
  const janelaAssistente = useJanelaAssistenteCanvas();
  const ladoPainel = ladoDoPainelCanvas(comAssistente && (initialData.surface ?? "followup") === "followup" && janelaAssistente.aberta, janelaAssistente.lado);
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
  const [estiloConexao, setEstiloConexao] = useState<EstiloConexao>(initial.edges[0]?.data?.visual_style ?? "angular");
  const [savedGraph, setSavedGraph] = useState<FlowGraph>(initialData.draft_graph ?? EMPTY_GRAPH);
  const [versaoSalva, setVersaoSalva] = useState(initialData.updated_at);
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
  const { canvasRef, canvasLivre, sinalCanvas, verificarSobreposicaoDoAssistente, retomarConversa } = useSobreposicaoDoFollowup();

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
  const alternarEstiloConexoes = useCallback(() => {
    const proximo = proximoEstiloConexao(estiloConexao);
    setEstiloConexao(proximo);
    setEdges((eds) => eds.map((e) => ({
      ...e,
      data: { priority: e.data?.priority ?? 0, condition: e.data?.condition ?? { type: "always" }, visual_style: proximo },
    })));
  }, [estiloConexao, setEdges]);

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
        data: { priority: 0, condition: fromBranch ?? { type: "always" }, visual_style: estiloConexao },
      };
      setEdges((eds) => addEdge(newEdge, eds));
    },
    [setEdges, nodes, estiloConexao],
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
      const palette = area.querySelector("[data-paleta-do-canvas]")?.getBoundingClientRect();
      const left = palette?.width ? palette.right + 24 : bounds.left + 24;
      const columns = Math.max(1, Math.floor((bounds.right - left) / 220));
      const index = nodes.length;
      addNodeAt(type, screenToFlowPosition({
        x: left + (index % columns) * 220,
        y: bounds.top + 120 + Math.floor(index / columns) * 150,
      }));
    },
    [nodes.length, addNodeAt, canvasRef, screenToFlowPosition],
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
      void fitView({ padding: 0.2, duration: 200 });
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
    <div className="relative h-full min-h-0 w-full overflow-hidden">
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
              versaoDoGrafo={graphsEqual(flow.draft_graph ?? EMPTY_GRAPH, savedGraph) ? flow.updated_at : versaoSalva}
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

      <div ref={canvasRef} className="relative h-full w-full" data-testid="flow-canvas" onDragOver={onDragOver} onDrop={onDrop}>
        <div data-paleta-do-canvas className={`pointer-events-none z-20 hidden lg:block ${paletaCanvasPosicao}`}>
          <div className="pointer-events-auto">
            <NodePalette onAdd={onPaletteAdd} surface={surface} />
          </div>
        </div>
        <ReactFlow
          className="canvas-conexoes-compartilhadas"
          nodes={nodes}
          edges={edgesForRender}
          nodeTypes={nodeTypes}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          onNodeClick={onNodeClick}
          onEdgeClick={onEdgeClick}
          onPaneClick={onPaneClick}
          onMove={(event) => { if (event) verificarSobreposicaoDoAssistente(); }}
          onNodeDrag={verificarSobreposicaoDoAssistente}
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
        >
          <AssistenteCanvasDecoracao controlesInterativos />
        </ReactFlow>
        {comAssistente && surface === "followup" && <AssistenteDoFollowup flowId={flowId} grafo={liveGraph} canvasLivre={canvasLivre} janela={janelaAssistente}
          sinalCanvas={sinalCanvas} onRetomarConversa={retomarConversa} onAplicar={(graph, esperado) => {
          // O usuário pode editar manualmente enquanto a IA prepara uma resposta.
          // Só aplicar se o canvas ainda corresponder à versão que ela leu.
          if (!graphsEqual(liveGraph, esperado)) return false;
          const rf = toReactFlow(graph);
          setNodes(rf.nodes);
          setEdges(rf.edges.map((edge) => {
            const anterior = edges.find((item) => item.id === edge.id && item.source === edge.source && item.target === edge.target);
            return anterior?.data?.visual_style && !edge.data?.visual_style
              ? { ...edge, data: { priority: edge.data?.priority ?? 0, condition: edge.data?.condition ?? { type: "always" }, visual_style: anterior.data.visual_style } }
              : edge;
          }));
          setSettings(graph.settings);
          setSelectedNodeId(null);
          setSelectedEdgeId(null);
          nextId.current = nextSequenceId(rf.nodes.map((node) => node.id));
          nextEdgeId.current = nextSequenceId(rf.edges.map((edge) => edge.id));
          return true;
        }} />}
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="absolute left-4 top-4 z-10 bg-surface shadow-xs lg:hidden"
          onClick={() => setPaletteOpen(true)}
        >
          <Plus size={14} aria-hidden /> {t("Adicionar nó")}
        </Button>
      </div>

      {/* Com o canvas ocupando a página inteira, os formulários precisam
          flutuar SOBRE ele: como irmãos no fluxo normal ficariam fora da tela.
          Em mobile, mantemos o bottom sheet com scroll e botão de fechar. */}
        {selectedNode && (
          <PainelDoCanvas data-testid="node-config-sheet" lado={ladoPainel} aoFechar={() => setSelectedNodeId(null)}>
              <NodeConfigPanel
                key={selectedNode.id}
                node={selectedNode}
                onChange={(patch) => updateNodeData(selectedNode.id, patch)}
                onDelete={() => deleteNode(selectedNode.id)}
                ramosLigados={ramosLigadosDoSelecionado}
                surface={surface}
                flowId={flowId}
                settings={settings}
                onSettingsChange={setSettings}
              />
          </PainelDoCanvas>
        )}

        {selectedEdge && (
          <PainelDoCanvas data-testid="edge-config-sheet" lado={ladoPainel} aoFechar={() => setSelectedEdgeId(null)}>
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
