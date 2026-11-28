"use client";
import { useT } from "@/hooks/i18n/useT";
import { useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { apiClient } from "@/lib/api/client";
import { Button } from "@/components/ui/button";
import { CaretDown, CaretUp, CheckCircle, CircleNotch, Robot } from "@/lib/ui/icons";
import type { Desenho } from "@/lib/automation/desenho-da-regra";
import { AssistenteComposer, useEscolhaDoAssistente } from "./AssistenteComposer";
import {
  AssistenteCanvasOverlay,
  BotaoJanelaAssistente,
  classeHistoricoCanvas,
  classeHistoricoJanela,
} from "./AssistenteCanvasOverlay";
import type { JanelaAssistenteCanvas } from "./useJanelaAssistenteCanvas";
import { AssistenteMensagem } from "./AssistenteMensagem";
import { AssistenteEstado } from "./AssistenteEstado";
import { HistoricoCanvasAviso } from "./HistoricoCanvasAviso";
import { useHistoricoCanvas } from "./useHistoricoCanvas";

type Estado = { nome: string; desenho: Desenho };
type Mensagem = { role: "user" | "assistant"; content: string };
type Resposta = { data: { resposta: string; edicao: (Estado & { descricao: string }) | null } };

/** Histórico próprio do designer. A resposta é apenas proposta até o canvas aceitar. */
export function AssistenteDaAutomacao({
  regraId,
  estado,
  onAplicar,
  janela,
}: {
  regraId: string | null;
  estado: Estado;
  onAplicar: (novo: Estado, esperado: Estado) => boolean;
  janela?: JanelaAssistenteCanvas;
}) {
  const t = useT();
  const [instrucao, setInstrucao] = useState("");
  const [mensagens, setMensagens] = useState<Mensagem[]>([]);
  const {
    pronto: historicoPronto,
    erroHistorico,
    tentarNovamente,
  } = useHistoricoCanvas("automation", regraId, mensagens, setMensagens);
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [aberto, setAberto] = useState(true);
  const [naoLidas, setNaoLidas] = useState(0);
  const [edicoes, setEdicoes] = useState(0);
  const [ultima, setUltima] = useState<{ antes: Estado; depois: Estado; indice: number } | null>(
    null,
  );
  const estadoAtual = useRef(estado);
  const emCurso = useRef(false);
  const abertoRef = useRef(true);
  const historicoId = useId();
  const escolha = useEscolhaDoAssistente();
  useLayoutEffect(() => {
    estadoAtual.current = estado;
  }, [estado]);
  const iguais = (a: Estado, b: Estado) => JSON.stringify(a) === JSON.stringify(b);

  async function enviarPergunta() {
    const texto = instrucao.trim();
    if (!texto || !historicoPronto || emCurso.current || !escolha.escolha) return;
    const anterior = structuredClone(estadoAtual.current);
    const proximas: Mensagem[] = [...mensagens, { role: "user", content: texto }];
    emCurso.current = true;
    setMensagens(proximas);
    setInstrucao("");
    setErro(null);
    setOcupado(true);
    try {
      const json = await apiClient.post<Resposta>(
        "/api/v1/assistente-gerencial/automacao",
        {
          regra_id: regraId,
          nome: anterior.nome,
          desenho: anterior.desenho,
          escolha: escolha.escolha,
          mensagens: proximas.slice(-12),
        },
        { timeoutMs: 120_000 },
      );
      const resultado = json.data;
      if (resultado.edicao) {
        const depois = { nome: resultado.edicao.nome, desenho: resultado.edicao.desenho };
        if (!iguais(estadoAtual.current, anterior) || !onAplicar(depois, anterior)) {
          throw new Error(
            "O canvas mudou durante a resposta. Nenhuma edição da IA foi aplicada. Repita o pedido.",
          );
        }
        setUltima({ antes: anterior, depois, indice: proximas.length });
        setEdicoes((n) => n + 1);
        abertoRef.current = false;
        setAberto(false);
        toast.success(
          t("Alterações aplicadas ao rascunho. Revise e salve antes de ligar a automação."),
        );
      }
      setMensagens((atual) => [...atual, { role: "assistant", content: resultado.resposta }]);
      if (!abertoRef.current) setNaoLidas((n) => n + 1);
    } catch (error) {
      setErro(error instanceof Error ? error.message : t("Não consegui atender esta solicitação."));
    } finally {
      emCurso.current = false;
      setOcupado(false);
    }
  }

  function desfazer() {
    if (!ultima) return;
    if (!iguais(estadoAtual.current, ultima.depois) || !onAplicar(ultima.antes, ultima.depois)) {
      setErro(t("O rascunho mudou depois da IA. Não vou apagar suas alterações manuais."));
      return;
    }
    setUltima(null);
    setMensagens((atual) => [
      ...atual,
      { role: "assistant", content: "Desfiz minha última edição no rascunho." },
    ]);
  }
  function enviar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void enviarPergunta();
  }
  const temHistorico = mensagens.length > 0 || ocupado || erro;
  return (
    <div aria-label={t("Assistente IA do designer de automações")}>
      <AssistenteCanvasOverlay
        janela={janela}
        tituloJanela={t("Assistente da automação")}
        historico={
          temHistorico && (
            <section
              className={`${classeHistoricoCanvas} ${janela?.aberta ? classeHistoricoJanela : ""}`}
              aria-label={t("Histórico do assistente de automações")}
            >
              {!janela?.aberta && (
                <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-1">
                  <div className="flex min-w-0 items-center gap-2">
                    <Robot size={18} className="text-text-muted" aria-hidden />
                    <span className="truncate font-medium">{t("Assistente da automação")}</span>
                    {ocupado && (
                      <CircleNotch
                        size={16}
                        className="animate-spin motion-reduce:animate-none"
                        aria-label={t("Processando")}
                      />
                    )}
                    {!aberto && naoLidas > 0 && (
                      <span role="status" className="text-xs text-accent">
                        {naoLidas === 1
                          ? t("1 nova")
                          : t("{quantidade} novas").replace("{quantidade}", String(naoLidas))}
                      </span>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <BotaoJanelaAssistente janela={mensagens.length > 0 ? janela : undefined} />
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-controls={historicoId}
                      aria-expanded={aberto}
                      onClick={() => {
                        abertoRef.current = !abertoRef.current;
                        setAberto(abertoRef.current);
                        if (abertoRef.current) setNaoLidas(0);
                      }}
                    >
                      {aberto ? (
                        <CaretDown size={16} aria-hidden />
                      ) : (
                        <CaretUp size={16} aria-hidden />
                      )}
                      <span className="hidden sm:inline">
                        {aberto ? t("Recolher") : t("Expandir")}
                      </span>
                    </Button>
                  </div>
                </div>
              )}
              <div
                id={historicoId}
                className={
                  aberto || janela?.aberta
                    ? `min-h-0 overflow-y-auto overscroll-contain ${janela?.aberta ? "flex-1 px-3 py-4" : ""}`
                    : "hidden"
                }
              >
                <div className="space-y-4 px-3 py-3 sm:px-4" role="log" aria-live="polite">
                  {mensagens.slice(-12).map((m, i) => {
                    const indice = mensagens.length - Math.min(12, mensagens.length) + i;
                    return (
                      <AssistenteMensagem
                        key={indice}
                        role={m.role}
                        content={m.content}
                        emJanela={janela?.aberta}
                        acoes={
                          ultima?.indice === indice && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              disabled={ocupado}
                              onClick={desfazer}
                              className="ml-1 px-2 text-xs lg:h-6"
                            >
                              {t("Desfazer")}
                            </Button>
                          )
                        }
                        rodape={
                          ultima?.indice === indice && (
                            <p className="mt-2 flex items-center gap-1.5 text-xs text-success-fg">
                              <CheckCircle size={16} aria-hidden />{" "}
                              {t("Edição aplicada ao rascunho · ainda não salva")}
                            </p>
                          )
                        }
                      />
                    );
                  })}
                  {ocupado && (
                    <AssistenteEstado tipo="ocupado">
                      {t("Consultando a IA e analisando a automação...")}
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
            id="pedido-automacao"
            value={instrucao}
            onChange={setInstrucao}
            onSubmit={enviar}
            onEnter={() => void enviarPergunta()}
            disabled={ocupado || !historicoPronto}
            minLength={1}
            maxLength={1500}
            placeholder={t("Pergunte ou peça alterações na automação...")}
            escolha={escolha}
            recolhivel={!janela?.aberta}
            compacto={janela?.aberta}
            recolherSinal={String(edicoes)}
          />
        }
      />
    </div>
  );
}
