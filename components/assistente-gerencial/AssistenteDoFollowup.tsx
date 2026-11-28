"use client";
import { useT } from "@/hooks/i18n/useT";
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { apiClient } from "@/lib/api/client";
import type { FlowGraph } from "@/lib/followup/graph-schema";
import { graphsEqual } from "@/lib/followup/graph-mappers";
import { CaretDown, CaretUp, CheckCircle, CircleNotch, Robot } from "@/lib/ui/icons";
import { AssistenteComposer, useEscolhaDoAssistente } from "./AssistenteComposer";
import { AssistenteEstado } from "./AssistenteEstado";
import { AssistenteMensagem } from "./AssistenteMensagem";
import {
  AssistenteCanvasOverlay,
  BotaoJanelaAssistente,
  classeHistoricoCanvas,
  classeHistoricoJanela,
} from "./AssistenteCanvasOverlay";
import type { JanelaAssistenteCanvas } from "./useJanelaAssistenteCanvas";
import { HistoricoCanvasAviso } from "./HistoricoCanvasAviso";
import { useHistoricoCanvas } from "./useHistoricoCanvas";

type Mensagem = { role: "user" | "assistant"; content: string };
interface Resposta {
  data: { resposta: string; edicao: { graph: FlowGraph; descricao: string } | null };
}

/** Este assistente tem conversa própria, restrita ao canvas aberto. Não compartilha
 * histórico nem ações com o Assistente Gerencial (popup/página completa). */
export function AssistenteDoFollowup({
  flowId,
  grafo,
  onAplicar,
  canvasLivre = false,
  sinalCanvas = 0,
  onRetomarConversa,
  janela,
}: {
  flowId: string;
  grafo: FlowGraph;
  onAplicar: (novo: FlowGraph, esperado: FlowGraph) => boolean;
  canvasLivre?: boolean;
  sinalCanvas?: number;
  onRetomarConversa?: () => void;
  janela?: JanelaAssistenteCanvas;
}) {
  const t = useT();
  const [instrucao, setInstrucao] = useState("");
  const [mensagens, setMensagens] = useState<Mensagem[]>([]);
  const {
    pronto: historicoPronto,
    erroHistorico,
    tentarNovamente,
  } = useHistoricoCanvas("followup", flowId, mensagens, setMensagens);
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [historicoAberto, setHistoricoAberto] = useState(true);
  const [respostasNaoLidas, setRespostasNaoLidas] = useState(0);
  const [edicoesAplicadas, setEdicoesAplicadas] = useState(0);
  const [ultimaEdicao, setUltimaEdicao] = useState<{
    antes: FlowGraph;
    depois: FlowGraph;
    indiceMensagem: number;
  } | null>(null);
  const grafoAtual = useRef(grafo);
  const envioEmCurso = useRef(false);
  useLayoutEffect(() => {
    grafoAtual.current = grafo;
  }, [grafo]);
  const historicoAbertoRef = useRef(true);
  const rolagemRef = useRef<HTMLDivElement>(null);
  const idHistorico = useId();
  const escolha = useEscolhaDoAssistente();

  useEffect(() => {
    if (historicoAberto && rolagemRef.current)
      rolagemRef.current.scrollTop = rolagemRef.current.scrollHeight;
  }, [historicoAberto, mensagens.length, ocupado, erro]);

  function alternarHistorico() {
    const aberto = !historicoAbertoRef.current;
    historicoAbertoRef.current = aberto;
    setHistoricoAberto(aberto);
    if (aberto) setRespostasNaoLidas(0);
  }

  async function enviarPergunta() {
    const texto = instrucao.trim();
    if (!texto || !historicoPronto || envioEmCurso.current || ocupado || !escolha.escolha) return;
    const anterior = structuredClone(grafoAtual.current);
    envioEmCurso.current = true;
    const proximas: Mensagem[] = [...mensagens, { role: "user", content: texto }];
    setMensagens(proximas);
    setInstrucao("");
    setErro(null);
    setOcupado(true);
    try {
      const json = await apiClient.post<Resposta>(
        "/api/v1/assistente-gerencial/fluxo",
        {
          flow_id: flowId,
          escolha: escolha.escolha,
          grafo: anterior,
          mensagens: proximas.slice(-12),
        },
        { timeoutMs: 120_000 },
      );
      const resultado = json.data;
      if (resultado.edicao) {
        if (!graphsEqual(grafoAtual.current, anterior)) {
          throw new Error(
            "O canvas mudou durante a resposta. Nenhuma edição foi aplicada. Repita o pedido para usar o estado atual.",
          );
        }
        if (!onAplicar(resultado.edicao.graph, anterior)) {
          throw new Error(t("O canvas mudou durante a aplicação. Nenhuma edição foi aplicada."));
        }
        setUltimaEdicao({
          antes: anterior,
          depois: resultado.edicao.graph,
          indiceMensagem: proximas.length,
        });
        setEdicoesAplicadas((atual) => atual + 1);
        historicoAbertoRef.current = false;
        setHistoricoAberto(false);
        toast.success(t("Alterações aplicadas ao rascunho. Revise e salve antes de publicar."));
      }
      setMensagens((atual) => [...atual, { role: "assistant", content: resultado.resposta }]);
      if (!historicoAbertoRef.current) setRespostasNaoLidas((atual) => atual + 1);
    } catch (e) {
      setErro(e instanceof Error ? e.message : t("Não consegui atender esta solicitação."));
    } finally {
      envioEmCurso.current = false;
      setOcupado(false);
    }
  }

  function desfazer() {
    if (!ultimaEdicao) return;
    if (!graphsEqual(grafoAtual.current, ultimaEdicao.depois)) {
      setErro(
        t("O rascunho foi alterado depois da IA. Não vou desfazer e apagar seu trabalho manual."),
      );
      return;
    }
    if (onAplicar(ultimaEdicao.antes, ultimaEdicao.depois)) {
      setUltimaEdicao(null);
      setMensagens((atual) => [
        ...atual,
        { role: "assistant", content: "Desfiz minha última edição no rascunho." },
      ]);
      if (!historicoAbertoRef.current) setRespostasNaoLidas((atual) => atual + 1);
      toast.success(t("Última edição da IA desfeita."));
    }
  }

  function enviar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void enviarPergunta();
  }

  const temHistorico = erro || ocupado || mensagens.length > 0 || ultimaEdicao;
  const mensagensVisiveis = mensagens.slice(-12);
  const inicioDasMensagens = mensagens.length - mensagensVisiveis.length;

  return (
    <div aria-label={t("Assistente IA do editor de follow-up")}>
      <AssistenteCanvasOverlay
        janela={janela}
        tituloJanela={t("Assistente do fluxo")}
        historico={
          temHistorico &&
          (!canvasLivre || janela?.aberta) && (
            <section
              data-followup-history={historicoAberto ? "open" : "collapsed"}
              className={`${classeHistoricoCanvas} ${janela?.aberta ? classeHistoricoJanela : ""}`}
              aria-label={t("Histórico do assistente do follow-up")}
            >
              {!janela?.aberta && (
                <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-1">
                  <div className="flex min-w-0 items-center gap-2">
                    <Robot size={18} className="shrink-0 text-text-muted" aria-hidden />
                    <span className="truncate font-medium text-text">
                      {t("Assistente do fluxo")}
                    </span>
                    {ocupado && (
                      <CircleNotch
                        size={16}
                        className="shrink-0 animate-spin text-text-muted motion-reduce:animate-none"
                        aria-label={t("Processando")}
                      />
                    )}
                    {!historicoAberto && ultimaEdicao && (
                      <span className="shrink-0 text-xs text-success-fg" role="status">
                        {t("Rascunho atualizado · não salvo")}
                      </span>
                    )}
                    {!historicoAberto && !ultimaEdicao && respostasNaoLidas > 0 && (
                      <span
                        className="shrink-0 rounded-sm bg-accent-soft px-2 py-0.5 text-xs text-accent"
                        role="status"
                      >
                        {respostasNaoLidas === 1
                          ? t("1 nova")
                          : t("{quantidade} novas").replace(
                              "{quantidade}",
                              String(respostasNaoLidas),
                            )}
                      </span>
                    )}
                    {!historicoAberto && erro && (
                      <span className="shrink-0 text-xs text-error-fg" role="status">
                        {t("Aviso")}
                      </span>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <BotaoJanelaAssistente janela={mensagens.length > 0 ? janela : undefined} />
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={alternarHistorico}
                      aria-controls={idHistorico}
                      aria-expanded={historicoAberto}
                      aria-label={
                        historicoAberto
                          ? t("Recolher histórico do assistente")
                          : t("Expandir histórico do assistente")
                      }
                      className="shrink-0 text-text-muted"
                    >
                      {historicoAberto ? (
                        <CaretDown size={16} aria-hidden />
                      ) : (
                        <CaretUp size={16} aria-hidden />
                      )}
                      <span className="hidden sm:inline">
                        {historicoAberto ? t("Recolher") : t("Expandir")}
                      </span>
                    </Button>
                  </div>
                </div>
              )}
              <div
                id={idHistorico}
                ref={rolagemRef}
                className={
                  historicoAberto || janela?.aberta
                    ? `min-h-0 overflow-y-auto overscroll-contain ${janela?.aberta ? "flex-1 px-3 py-4" : ""}`
                    : "hidden"
                }
              >
                <div
                  className="space-y-4 px-3 py-3 sm:px-4"
                  role="log"
                  aria-live="polite"
                  aria-relevant="additions text"
                >
                  {mensagensVisiveis.map((m, i) => {
                    const indice = inicioDasMensagens + i;
                    return (
                      <AssistenteMensagem
                        key={indice}
                        role={m.role}
                        content={m.content}
                        emJanela={janela?.aberta}
                        acoes={
                          ultimaEdicao?.indiceMensagem === indice && (
                            <Button
                              size="sm"
                              type="button"
                              variant="ghost"
                              onClick={desfazer}
                              disabled={ocupado}
                              aria-label={t("Desfazer última alteração da IA")}
                              className="ml-1 px-2 text-xs lg:h-6"
                            >
                              {t("Desfazer")}
                            </Button>
                          )
                        }
                        rodape={
                          ultimaEdicao?.indiceMensagem === indice && (
                            <p className="mt-2 flex items-center gap-1.5 text-xs text-success-fg">
                              <CheckCircle size={16} className="shrink-0" aria-hidden />
                              {t("Edição aplicada ao rascunho · ainda não salva")}
                            </p>
                          )
                        }
                      />
                    );
                  })}
                  {ocupado && (
                    <AssistenteEstado tipo="ocupado">
                      {t("Consultando a IA e analisando o fluxo...")}
                    </AssistenteEstado>
                  )}
                  {erro && <AssistenteEstado tipo="erro">{erro}</AssistenteEstado>}
                  {erroHistorico && (
                    <HistoricoCanvasAviso
                      erro={erroHistorico}
                      onTentarNovamente={tentarNovamente}
                    />
                  )}
                </div>
              </div>
            </section>
          )
        }
        composer={
          <AssistenteComposer
            id="pedido-fluxo"
            value={instrucao}
            onChange={setInstrucao}
            onSubmit={enviar}
            onEnter={() => void enviarPergunta()}
            disabled={ocupado || !historicoPronto}
            minLength={1}
            maxLength={1500}
            placeholder={t("Pergunte ou peça alterações no fluxo...")}
            escolha={escolha}
            recolhivel={!janela?.aberta}
            compacto={janela?.aberta}
            recolherSinal={`${edicoesAplicadas}:${sinalCanvas}`}
            onExpandir={onRetomarConversa}
          />
        }
      />
    </div>
  );
}
