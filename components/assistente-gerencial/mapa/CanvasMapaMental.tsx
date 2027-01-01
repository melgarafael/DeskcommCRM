"use client";
import { useT } from "@/hooks/i18n/useT";
import {
  memo,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  Handle,
  NodeToolbar,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useNodesInitialized,
  useReactFlow,
  type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { useMapaSessao } from "./MapaSessao";
import type { TopicoMental } from "@/lib/assistente-gerencial/mapa/estado";
import { Background, Controls } from "@xyflow/react";
import { ConteudoBlocoStudio } from "./BlocosStudio";
import { ChartBar, Users, Megaphone, Globe, ListChecks } from "@/lib/ui/icons";
import { Note, Palette, Plus } from "@/lib/ui/icons";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { bibliotecaStudio } from "@/lib/assistente-gerencial/studio/blocos";
import { LinhaConexaoCanvas } from "@/components/visual/LinhaConexaoCanvas";
import { visualDaConexao } from "@/lib/visual/estilo-conexao";
import { corChipBlocoStudio } from "./cores";
import { iconeNoChip, selecaoNoCanvas } from "@/lib/visual/painel-canvas";

const iconesBloco = {
  indicadores: ChartBar,
  oportunidades: Users,
  meta_ads: Megaphone,
  google_ads: Globe,
  plano: ListChecks,
};

const tons = {
  neutro: "border-border bg-surface text-text",
  destaque: "border-accent bg-accent-soft text-text",
  suave: "border-border-control bg-surface-elevated text-text",
  informacao: "border-info bg-info-bg text-text",
} as const;
const formas = {
  cartao: "rounded-md",
  arredondado: "rounded-2xl",
  capsula: "rounded-full",
} as const;
const opcoesDeCor = [
  { tom: "neutro", nome: "Neutro", classe: "bg-surface" },
  { tom: "destaque", nome: "Destaque", classe: "bg-accent-soft" },
  { tom: "suave", nome: "Suave", classe: "bg-surface-elevated" },
  { tom: "informacao", nome: "Informação", classe: "bg-info-bg" },
] as const;

function MenuAdicionar({
  origem,
  comoIrmao = false,
  sourceHandle,
  aoEscolher,
}: {
  origem: string;
  comoIrmao?: boolean;
  sourceHandle?: string;
  aoEscolher?: () => void;
}) {
  const t = useT();
  const mapa = useMapaSessao();
  return (
    <>
      <p className="px-2 pb-1 text-xs font-medium text-text-muted">
        {comoIrmao ? t("Adicionar tópico irmão") : t("Adicionar conectado ao bloco")}
      </p>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className="w-full justify-start"
        onClick={() => {
          if (comoIrmao) mapa.adicionarIrmao(origem);
          else mapa.adicionarTopico(origem, sourceHandle);
          aoEscolher?.();
        }}
      >
        {t("Tópico simples")}
      </Button>
      {bibliotecaStudio.map((item) => {
        const ItemIcone = iconesBloco[item.tipo];
        return (
          <Button
            key={item.tipo}
            type="button"
            size="sm"
            variant="ghost"
            className="w-full justify-start gap-2"
            onClick={() => {
              mapa.adicionarBloco(item.tipo, origem, comoIrmao, sourceHandle);
              aoEscolher?.();
            }}
          >
            <ItemIcone size={16} aria-hidden />
            {t(item.nome)}
          </Button>
        );
      })}
    </>
  );
}

const Topico = memo(function Topico({ id, data, selected }: NodeProps<TopicoMental>) {
  const t = useT();
  const mapa = useMapaSessao();
  const [editando, setEditando] = useState(false);
  const [saidaAtiva, setSaidaAtiva] = useState<string | null>(null);
  const [menuAberto, setMenuAberto] = useState<string | null>(null);
  const sairRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (sairRef.current) clearTimeout(sairRef.current);
    },
    [],
  );
  const [texto, setTexto] = useState(data.label);
  const classe = `${tons[data.tom ?? "neutro"]} ${formas[data.forma ?? "arredondado"]}`;
  const Icone = data.bloco ? iconesBloco[data.bloco.tipo] : null;
  const selecionado = selected || mapa.selecionadoId === id;
  const botoesAdicionar = data.bloco
    ? [
        {
          chave: "direita",
          nome: t("à direita"),
          classe: "right-[-2rem] top-1/2 -translate-y-1/2",
          sourceHandle: "saida-direita",
          comoIrmao: false,
        },
        {
          chave: "superior",
          nome: t("pela saída superior"),
          classe: "top-[-2rem] left-1/2 -translate-x-1/2",
          sourceHandle: "saida-superior",
          comoIrmao: false,
        },
        {
          chave: "inferior",
          nome: t("pela saída inferior"),
          classe: "bottom-[-2rem] left-1/2 -translate-x-1/2",
          sourceHandle: "saida-inferior",
          comoIrmao: false,
        },
      ]
    : [
        {
          chave: "direita",
          nome: t("subtópico"),
          classe: "right-[-2rem] top-1/2 -translate-y-1/2",
          sourceHandle: "saida-direita",
          comoIrmao: false,
        },
      ];

  function confirmar() {
    const titulo = texto.trim().slice(0, 140);
    if (titulo && titulo !== data.label) mapa.atualizarTopico(id, { label: titulo });
    setEditando(false);
  }

  function destacarSaida(event: ReactPointerEvent<HTMLDivElement>) {
    if (menuAberto || event.pointerType === "touch") return;
    const rect = event.currentTarget.getBoundingClientRect();
    const pontos = data.bloco
      ? [
          { chave: "direita", x: rect.right, y: rect.top + rect.height / 2 },
          { chave: "superior", x: rect.left + rect.width / 2, y: rect.top },
          { chave: "inferior", x: rect.left + rect.width / 2, y: rect.bottom },
        ]
      : [{ chave: "direita", x: rect.right, y: rect.top + rect.height / 2 }];
    const maisProxima = pontos.reduce((melhor, ponto) =>
      Math.hypot(event.clientX - ponto.x, event.clientY - ponto.y) <
      Math.hypot(event.clientX - melhor.x, event.clientY - melhor.y)
        ? ponto
        : melhor,
    );
    setSaidaAtiva(maisProxima.chave);
  }

  return (
    <>
      <NodeToolbar
        isVisible={selecionado && !editando && !data.bloco}
        position={Position.Top}
        className="nodrag flex items-center gap-1 rounded-md border border-border bg-surface p-1 shadow-xs"
      >
        <Popover>
          <PopoverTrigger asChild>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="!h-8 !w-8"
              aria-label={t("Mudar cor do tópico")}
              title={t("Cor")}
            >
              <Palette aria-hidden />
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-44 p-2">
            <p className="mb-2 text-xs text-text-muted">{t("Cor do tópico")}</p>
            <div className="flex gap-1">
              {opcoesDeCor.map((opcao) => (
                <Button
                  key={opcao.tom}
                  type="button"
                  size="icon"
                  variant="outline"
                  className={`!h-8 !w-8 ${opcao.classe}`}
                  aria-label={t(opcao.nome)}
                  aria-pressed={(data.tom ?? "neutro") === opcao.tom}
                  onClick={() => mapa.atualizarTopico(id, { tom: opcao.tom })}
                />
              ))}
            </div>
          </PopoverContent>
        </Popover>
        <Popover>
          <PopoverTrigger asChild>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-label={t("Mudar formato do tópico")}
            >
              {t("Formato")}
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-40 p-2">
            {(
              [
                ["cartao", t("Cartão")],
                ["arredondado", t("Arredondado")],
                ["capsula", t("Cápsula")],
              ] as const
            ).map(([forma, nome]) => (
              <Button
                key={forma}
                type="button"
                size="sm"
                variant="ghost"
                className="w-full justify-start"
                aria-pressed={(data.forma ?? "arredondado") === forma}
                onClick={() => mapa.atualizarTopico(id, { forma })}
              >
                {nome}
              </Button>
            ))}
          </PopoverContent>
        </Popover>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          aria-label={t("Alternar tamanho do texto")}
          aria-pressed={data.tamanho === "grande"}
          onClick={() =>
            mapa.atualizarTopico(id, { tamanho: data.tamanho === "grande" ? "normal" : "grande" })
          }
        >
          {t("Texto")}
        </Button>
        <Popover>
          <PopoverTrigger asChild>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="!h-8 !w-8"
              aria-label={t("Editar nota do tópico")}
              title={t("Nota")}
            >
              <Note aria-hidden />
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-64 p-2">
            <label className="text-xs text-text-muted" htmlFor={`nota-${id}`}>
              {t("Nota do tópico")}
            </label>
            <Textarea
              id={`nota-${id}`}
              key={data.nota ?? ""}
              defaultValue={data.nota ?? ""}
              maxLength={800}
              rows={3}
              className="mt-1"
              onBlur={(event) => mapa.atualizarTopico(id, { nota: event.target.value.trim() })}
            />
          </PopoverContent>
        </Popover>
      </NodeToolbar>
      <div
        className={`relative min-w-36 border px-4 py-3 shadow-xs transition-[border-color,box-shadow] duration-fast ${data.bloco ? "w-72 max-w-[80vw] text-left" : "max-w-60 text-center"} ${classe} ${selected || mapa.selecionadoId === id ? selecaoNoCanvas : ""}`}
        onDoubleClick={(event) => {
          event.stopPropagation();
          setTexto(data.label);
          setEditando(true);
        }}
        onPointerEnter={() => {
          if (sairRef.current) clearTimeout(sairRef.current);
        }}
        onPointerMove={destacarSaida}
        onPointerLeave={() => {
          sairRef.current = setTimeout(() => setSaidaAtiva(null), 200);
        }}
        title={t("Duplo clique para editar o texto")}
        data-testid="topico-mental"
      >
        <Handle id="entrada-esquerda" type="target" position={Position.Left} />
        {editando ? (
          <input
            autoFocus
            aria-label={t("Título do tópico")}
            className="nodrag nowheel w-full min-w-28 bg-transparent text-center text-base text-text ring-0 outline-hidden md:text-sm"
            maxLength={140}
            value={texto}
            onChange={(event) => setTexto(event.target.value)}
            onBlur={confirmar}
            onPointerDown={(event) => event.stopPropagation()}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === "Enter") {
                event.preventDefault();
                confirmar();
              }
              if (event.key === "Escape") {
                event.preventDefault();
                setEditando(false);
              }
            }}
          />
        ) : (
          <div
            className={`flex items-center gap-2 font-medium break-words ${data.bloco ? "" : "justify-center"} ${data.tamanho === "grande" ? "text-base" : "text-sm"}`}
          >
            {Icone && data.bloco && (
              <span className={`${iconeNoChip} ${corChipBlocoStudio[data.bloco.tipo]}`}>
                <Icone size={14} aria-hidden />
              </span>
            )}
            {data.label}
          </div>
        )}
        {data.nota && (
          <span
            className="mt-1 block max-w-44 truncate text-xs font-normal text-text-muted"
            title={data.nota}
          >
            {data.nota}
          </span>
        )}
        {data.bloco && <ConteudoBlocoStudio id={id} bloco={data.bloco} />}
        <Handle id="saida-direita" type="source" position={Position.Right} />
        {data.bloco && (
          <>
            <Handle
              id="saida-superior"
              type="source"
              position={Position.Top}
              title={t("Saída superior")}
            />
            <Handle
              id="saida-inferior"
              type="source"
              position={Position.Bottom}
              title={t("Saída inferior")}
            />
            <Handle
              id="saida-inferior-esquerda"
              type="source"
              position={Position.Bottom}
              style={{ left: "33%", opacity: 0, pointerEvents: "none" }}
              aria-hidden
            />
            <Handle
              id="saida-inferior-direita"
              type="source"
              position={Position.Bottom}
              style={{ left: "67%", opacity: 0, pointerEvents: "none" }}
              aria-hidden
            />
            <Handle
              id="entrada-inferior"
              type="target"
              position={Position.Bottom}
              style={{ left: "33%", opacity: 0, pointerEvents: "none" }}
              aria-hidden
            />
          </>
        )}
        {!editando &&
          botoesAdicionar.map((botao) => (
            <Popover
              key={botao.chave}
              onOpenChange={(aberto) => {
                setMenuAberto(aberto ? botao.chave : null);
                if (aberto) setSaidaAtiva(botao.chave);
              }}
            >
              <PopoverTrigger asChild>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className={`nodrag absolute z-10 !h-8 !w-8 !rounded-full !p-0 transition-[opacity,transform] duration-base ease-out focus-visible:opacity-100 motion-reduce:transition-opacity motion-reduce:duration-fast ${saidaAtiva === botao.chave || menuAberto === botao.chave ? "scale-100 opacity-100" : "pointer-events-none scale-90 opacity-0"} ${botao.classe}`}
                  aria-label={t("Adicionar {direcao} de {topico}")
                    .replace("{direcao}", botao.nome)
                    .replace("{topico}", data.label)}
                  title={t("Adicionar {direcao}").replace("{direcao}", botao.nome)}
                  onPointerEnter={() => {
                    if (sairRef.current) clearTimeout(sairRef.current);
                    setSaidaAtiva(botao.chave);
                  }}
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={(event) => event.stopPropagation()}
                >
                  <span className="flex size-4 items-center justify-center rounded-full bg-accent text-accent-foreground shadow-xs">
                    <Plus aria-hidden className="!size-2.5" />
                  </span>
                </Button>
              </PopoverTrigger>
              <PopoverContent
                side="right"
                align="start"
                className="nodrag nowheel max-h-[min(65dvh,420px)] w-64 overflow-y-auto p-2"
                onPointerDown={(event) => event.stopPropagation()}
              >
                <MenuAdicionar
                  origem={id}
                  comoIrmao={botao.comoIrmao}
                  sourceHandle={botao.sourceHandle}
                />
              </PopoverContent>
            </Popover>
          ))}
      </div>
    </>
  );
});

const tiposDeNos = { topico: Topico };

function AreaMapa() {
  const t = useT();
  const mapa = useMapaSessao();
  const areaRef = useRef<HTMLDivElement>(null);
  const { fitView, getNodes, getViewport } = useReactFlow<TopicoMental>();
  const prontos = useNodesInitialized();
  const { idStudio, setViewport } = mapa;
  const ultimaQuantidade = useRef<number | null>(null);
  // No celular a primeira posição do grafo pode ficar além da borda da tela.
  // Ajustar a câmera após a medição nunca desloca os blocos nem muda o desenho.
  useEffect(() => {
    const area = areaRef.current;
    if (!area || !prontos || !mapa.nodes.length || ultimaQuantidade.current === mapa.nodes.length)
      return;
    const inicial = ultimaQuantidade.current === null;
    ultimaQuantidade.current = mapa.nodes.length;
    if (area.clientWidth >= 768) return;
    const { x, y, zoom } = getViewport();
    const cortado = getNodes().some((n) => {
      const left = x + n.position.x * zoom,
        top = y + n.position.y * zoom;
      return (
        left < 0 ||
        top < 108 ||
        left + (n.measured?.width ?? 0) * zoom > area.clientWidth ||
        top + (n.measured?.height ?? 0) * zoom > area.clientHeight - 100
      );
    });
    if (cortado)
      void fitView({ padding: "20px", maxZoom: 1, minZoom: 0.25 }).then(() => {
        if (!inicial || !idStudio) setViewport(getViewport());
      });
  }, [prontos, mapa.nodes.length, fitView, getNodes, getViewport, idStudio, setViewport]);
  const conexaoCriadaRef = useRef(false);
  const [menuSolto, setMenuSolto] = useState<{
    origem: string;
    sourceHandle?: string;
    x: number;
    y: number;
  } | null>(null);
  const selecionado =
    mapa.selecionadoId && mapa.nodes.some((n) => n.id === mapa.selecionadoId)
      ? mapa.selecionadoId
      : null;

  function atalhos(event: ReactKeyboardEvent<HTMLDivElement>) {
    // Nunca capturar Tab/Enter/Delete nos campos, botões nem no composer sobreposto.
    const alvo = event.target;
    if (
      alvo instanceof Element &&
      alvo.closest("input,textarea,select,button,a,[contenteditable='true']")
    )
      return;
    const meta = event.ctrlKey || event.metaKey;
    if (meta && event.key.toLowerCase() === "z") {
      event.preventDefault();
      if (event.shiftKey) mapa.refazer();
      else mapa.desfazer();
      return;
    }
    if (meta && event.key.toLowerCase() === "y") {
      event.preventDefault();
      mapa.refazer();
      return;
    }
    if (!selecionado || meta || event.altKey) return;
    if (event.key === "Tab") {
      event.preventDefault();
      mapa.adicionarTopico(selecionado);
    } else if (event.key === "Enter") {
      event.preventDefault();
      mapa.adicionarIrmao(selecionado);
    } else if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      mapa.excluirTopico(selecionado);
    }
  }

  return (
    <div
      ref={areaRef}
      className="absolute inset-0 focus-visible:outline-2 focus-visible:outline-accent"
      tabIndex={0}
      onKeyDown={atalhos}
      aria-label={t(
        "Quadro visual interativo do Studio visual. Selecione um tópico para usar Tab ou Enter.",
      )}
      data-testid="canvas-gerencial"
    >
      <ReactFlow<TopicoMental>
        className="canvas-conexoes-compartilhadas"
        nodes={mapa.nodes}
        edges={mapa.edges.map((edge) => ({
          ...edge,
          ...visualDaConexao(mapa.estiloConexao),
          data: { ...edge.data, visual_style: mapa.estiloConexao },
        }))}
        nodeTypes={tiposDeNos}
        connectionLineComponent={(props) => (
          <LinhaConexaoCanvas {...props} estilo={mapa.estiloConexao} />
        )}
        onNodesChange={mapa.alterarNos}
        onEdgesChange={mapa.alterarArestas}
        onConnectStart={() => {
          conexaoCriadaRef.current = false;
          setMenuSolto(null);
        }}
        onConnect={({ source, target, sourceHandle, targetHandle }) => {
          conexaoCriadaRef.current = true;
          mapa.conectar(source, target, sourceHandle, targetHandle);
        }}
        onConnectEnd={(event, connection) => {
          if (
            conexaoCriadaRef.current ||
            !connection.fromNode ||
            connection.toNode ||
            connection.fromHandle?.type !== "source"
          )
            return;
          const ponto = "changedTouches" in event ? event.changedTouches[0] : event;
          if (!ponto) return;
          const alvo = document.elementFromPoint(ponto.clientX, ponto.clientY);
          if (!alvo?.classList.contains("react-flow__pane")) return;
          setMenuSolto({
            origem: connection.fromNode.id,
            sourceHandle: connection.fromHandle.id ?? undefined,
            x: ponto.clientX,
            y: ponto.clientY,
          });
        }}
        onNodeClick={(_, node) => {
          mapa.setSelecionadoId(node.id);
          areaRef.current?.focus({ preventScroll: true });
        }}
        onPaneClick={() => {
          mapa.setSelecionadoId(null);
          areaRef.current?.focus({ preventScroll: true });
        }}
        onNodeDragStart={mapa.iniciarArraste}
        onNodeDragStop={mapa.finalizarArraste}
        defaultViewport={mapa.viewport}
        onMoveEnd={(evento, proximo) => {
          if (evento) mapa.setViewport(proximo);
        }}
        fitView={false}
        deleteKeyCode={null}
        minZoom={0.25}
        maxZoom={2}
        aria-label={t("Canvas do Studio visual com zoom, arraste e conexões")}
      >
        <Background />
        <Controls
          position="bottom-left"
          showInteractive={false}
          className="bottom-5! left-5! max-lg:bottom-2! max-lg:left-1/2! max-lg:m-0! max-lg:-translate-x-1/2! max-lg:flex-row!"
        />
      </ReactFlow>
      <Popover
        open={menuSolto !== null}
        onOpenChange={(aberto) => {
          if (!aberto) setMenuSolto(null);
        }}
      >
        {menuSolto && (
          <PopoverAnchor asChild>
            <span
              className="pointer-events-none fixed size-px"
              style={{ left: menuSolto.x, top: menuSolto.y }}
            />
          </PopoverAnchor>
        )}
        <PopoverContent
          side="right"
          align="start"
          className="max-h-[min(65dvh,420px)] w-64 overflow-y-auto p-2"
        >
          {menuSolto && (
            <MenuAdicionar
              origem={menuSolto.origem}
              sourceHandle={menuSolto.sourceHandle}
              aoEscolher={() => setMenuSolto(null)}
            />
          )}
        </PopoverContent>
      </Popover>
    </div>
  );
}

export function CanvasMapaMental() {
  return (
    <ReactFlowProvider>
      <AreaMapa />
    </ReactFlowProvider>
  );
}
