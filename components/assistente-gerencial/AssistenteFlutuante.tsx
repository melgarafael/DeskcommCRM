"use client";

import { useEffect, useRef, useState, type FormEvent, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { ArrowSquareOut, ArrowsClockwise, PaperPlaneTilt, Robot, X } from "@/lib/ui/icons";
import { usePecaDoRodape, type PecaDoRodape } from "@/lib/ui/rodape-ocupado";
import { AssistenteMensagem } from "./AssistenteMensagem";
import { useJanelaAssistenteCanvas } from "./useJanelaAssistenteCanvas";
import { useVagaDoAssistente } from "./VagaDoAssistente";

import { RevisaoDaTarefa } from "./RevisaoDaTarefa";
import { diaLocalDoPrazo } from "@/lib/tarefas/tipos";
import type { RascunhoDeTarefa } from "@/lib/assistente-gerencial/rascunho-de-tarefa";

type Mensagem = {
  proposta?: { tarefa: RascunhoDeTarefa; chave: string };
  recibo?: boolean;
  role: "user" | "assistant";
  content: string;
  caminho: string;
  conversa: string | null;
  fontes?: string[];
  sugestoes?: string[];
  tela?: string;
};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * O botão fica no canto de baixo de TODA tela de `/app`, então ele é peça do
 * rodapé (contrato em `lib/ui/rodape-ocupado.tsx`): declarado, a casca, a grade
 * do Inbox, os editores, a gaveta do canvas, o aviso de proposta e os toasts
 * descontam a faixa dele. Sem a declaração ele cobria o "Responder" do Inbox
 * em 768px e o "Excluir nó" do editor no celular (prova de tela do #6111).
 */
export const ASSISTENTE_FLUTUANTE: PecaDoRodape = {
  dono: "components/assistente-gerencial/AssistenteFlutuante.tsx",
  distancia: 96,
  altura: 44,
};
const BASE = `${ASSISTENTE_FLUTUANTE.distancia}px`;
const ALTURA_DA_JANELA = `min(630px, calc(100dvh - ${BASE} - 5rem))`;

export function AssistenteFlutuante({
  organizacao,
  usuario,
}: {
  organizacao: string;
  usuario: string;
}) {
  const t = useT();
  const pathname = usePathname();
  const parametros = useSearchParams();
  const idDaInbox = pathname === "/app/inbox" ? parametros?.get("id") : null;
  const conversaAtual = idDaInbox && uuid.test(idDaInbox) ? idDaInbox : null;
  const { aberta, alternar, painelRef, posicao, iniciarArraste } = useJanelaAssistenteCanvas();
  const [ampliada, ampliar] = useState(false);
  const [texto, escrever] = useState("");
  const [historico, conversar] = useState<Mensagem[]>([]);
  const [expiraEm, expirar] = useState<number | null>(null);
  const [preparar, permitirPreparo] = useState(false);
  const [contextoAnterior, guardarContexto] = useState([pathname, conversaAtual].join(":"));
  const contexto = [pathname, conversaAtual].join(":");
  if (contexto !== contextoAnterior) {
    guardarContexto(contexto);
    permitirPreparo(false);
    conversar((itens) => itens.map((item) => ({ ...item, proposta: undefined })));
  }
  const [aviso, avisar] = useState("");
  const [ocupado, aguardar] = useState(false);
  const pedido = useRef<AbortController | null>(null);
  const botao = useRef<HTMLButtonElement>(null);
  const origem = useRef<HTMLElement | null>(null);
  const devolverFoco = useRef(false);
  const campo = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const ancora = usePecaDoRodape(ASSISTENTE_FLUTUANTE);
  const vaga = useVagaDoAssistente();
  useEffect(() => () => pedido.current?.abort(), []);
  useEffect(() => {
    if (aberta) campo.current?.focus({ preventScroll: true });
    else if (devolverFoco.current) {
      devolverFoco.current = false;
      const volta = origem.current?.isConnected ? origem.current : botao.current;
      volta?.focus({ preventScroll: true });
    }
  }, [aberta]);
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [historico, aberta]);
  function abrir(event: MouseEvent<HTMLElement>) {
    origem.current = event.currentTarget;
    alternar();
  }
  function fechar() {
    devolverFoco.current = true;
    ampliar(false);
    alternar();
  }
  useEffect(() => {
    if (expiraEm === null) return;
    const timer = window.setTimeout(
      () => {
        conversar([]);
        expirar(null);
      },
      Math.max(0, expiraEm - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [expiraEm]);
  async function enviar(event: FormEvent) {
    event.preventDefault();
    const pergunta = texto.trim();
    if (!pergunta || pedido.current) return;
    const caminho = pathname ?? "/app";
    const conversa = conversaAtual;
    const nova: Mensagem = { role: "user", content: pergunta, caminho, conversa };
    const mensagens = [
      ...historico.filter(
        (m) =>
          expiraEm !== null &&
          expiraEm > Date.now() &&
          m.caminho === caminho &&
          m.conversa === conversa,
      ),
      nova,
    ]
      .slice(-12)
      .map(({ role, content, sugestoes }) => ({
        role,
        content: (role === "assistant" && sugestoes?.length
          ? [content, ...sugestoes.map((opcao, indice) => `${indice + 1}. ${opcao}`)].join("\n")
          : content
        ).slice(0, 2000),
      }));
    const controller = new AbortController();
    pedido.current = controller;
    avisar("");
    aguardar(true);
    try {
      const { data } = await apiClient.post<{
        data: {
          resposta: string;
          fontes: string[];
          tela: string;
          sugestoes?: string[];
          tarefa?: RascunhoDeTarefa;
        };
      }>(
        "/api/v1/assistente-gerencial/conversa",
        {
          modo: preparar ? "preparar" : "orientar",
          dia_local: diaLocalDoPrazo(new Date().toISOString()),
          organizacao_da_aba: organizacao,
          usuario_da_aba: usuario,
          caminho,
          conversa_id: conversa,
          mensagens,
        },
        { signal: controller.signal, timeoutMs: 120_000 },
      );
      if (controller.signal.aborted) return;
      const resposta: Mensagem = {
        ...nova,
        role: "assistant",
        content: data.resposta,
        fontes: data.fontes,
        sugestoes: data.sugestoes,
        tela: data.tela,
        proposta:
          preparar && data.tarefa ? { tarefa: data.tarefa, chave: crypto.randomUUID() } : undefined,
      };
      const agora = Date.now();
      const vigente = expiraEm !== null && expiraEm > agora;
      conversar((anteriores) => [...(vigente ? anteriores : []), nova, resposta].slice(-12));
      if (!vigente) expirar(agora + 86_400_000);
      escrever("");
    } catch (erro) {
      if (!controller.signal.aborted)
        avisar(erro instanceof Error ? erro.message : t("Não consegui atender esta solicitação."));
    } finally {
      pedido.current = null;
      if (!controller.signal.aborted) aguardar(false);
    }
  }
  return (
    <>
      {aberta && (
        <section
          id="conversa-global-operador"
          ref={painelRef}
          role="dialog"
          aria-label={t("Assistente do CRM")}
          onKeyDown={(e) => {
            if (e.key === "Escape" && e.currentTarget.contains(e.target as Node)) fechar();
          }}
          style={
            ampliada
              ? undefined
              : posicao
                ? {
                    left: `clamp(8px,${posicao.x}px,calc(100vw - min(390px,100vw - 2rem) - 8px))`,
                    top: `clamp(8px,${posicao.y}px,calc(100dvh - ${ALTURA_DA_JANELA} - 8px))`,
                    height: ALTURA_DA_JANELA,
                  }
                : { bottom: `calc(${BASE} + 3.5rem)`, right: "1.5rem", height: ALTURA_DA_JANELA }
          }
          className={`fixed z-50 flex min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-card shadow-xl ${ampliada ? "inset-3 sm:inset-8" : "w-[min(390px,calc(100vw-2rem))]"}`}
        >
          <div
            onPointerDown={ampliada ? undefined : iniciarArraste}
            className="flex shrink-0 cursor-grab touch-none items-center justify-between gap-2 border-b border-border bg-card px-3 py-2 select-none"
          >
            <span className="min-w-0 truncate text-sm font-medium text-text">
              {t("Assistente do CRM")}
            </span>
            <div className="flex items-center gap-1">
              <Button
                variant="ghost"
                size="icon"
                aria-label={t("Reiniciar conversa do assistente")}
                disabled={ocupado}
                onClick={() => {
                  conversar([]);
                  expirar(null);
                  escrever("");
                  avisar("");
                  campo.current?.focus();
                }}
              >
                <ArrowsClockwise size={17} />
              </Button>
              <Button
                variant="ghost"
                size="sm"
                aria-label={ampliada ? t("Recolher") : t("Expandir")}
                aria-expanded={ampliada}
                onClick={() => ampliar(!ampliada)}
              >
                <ArrowSquareOut size={17} />
                <span className="hidden sm:inline">{ampliada ? t("Recolher") : t("Expandir")}</span>
              </Button>
              <Button variant="ghost" size="icon" aria-label={t("Fechar")} onClick={fechar}>
                <X size={17} />
              </Button>
            </div>
          </div>
          <div className="flex min-h-0 flex-1 flex-col bg-surface-elevated">
            <div
              ref={log}
              role="log"
              aria-live="polite"
              className="min-h-0 flex-1 space-y-4 overflow-y-auto px-3 py-3 sm:px-4"
            >
              {historico.map((m, i) => (
                <AssistenteMensagem
                  key={i}
                  {...m}
                  emJanela
                  rodape={
                    m.role === "assistant" && (
                      <div>
                        {i === historico.length - 1 &&
                        m.caminho === pathname &&
                        m.conversa === conversaAtual &&
                        !ocupado &&
                        !texto &&
                        m.sugestoes?.length ? (
                          <div className="mt-2 flex flex-wrap gap-2">
                            {m.sugestoes.map((sugestao) => (
                              <Button
                                key={sugestao}
                                type="button"
                                variant="secondary"
                                size="sm"
                                className="h-auto min-h-11 max-w-full py-2 break-words whitespace-normal"
                                onClick={() => {
                                  escrever(sugestao);
                                  campo.current?.focus();
                                }}
                              >
                                {sugestao}
                              </Button>
                            ))}
                          </div>
                        ) : null}
                        {preparar &&
                          !ocupado &&
                          i === historico.length - 1 &&
                          m.proposta &&
                          m.caminho === pathname &&
                          m.conversa === conversaAtual && (
                            <RevisaoDaTarefa
                              key={m.proposta.chave}
                              proposta={m.proposta.tarefa}
                              chave={m.proposta.chave}
                              organizacao={organizacao}
                              usuario={usuario}
                              concluir={(recibo, gravada) => {
                                conversar((itens) =>
                                  itens.map((item) =>
                                    item === m
                                      ? {
                                          ...item,
                                          proposta: undefined,
                                          content: recibo,
                                          recibo: gravada,
                                        }
                                      : item,
                                  ),
                                );
                              }}
                            />
                          )}
                        {m.recibo && (
                          <Link className="underline" href="/app/tasks">
                            {t("Tarefas")}
                          </Link>
                        )}
                        <small className="mt-1 block break-all text-text-muted">
                          {t(m.tela ?? "CRM")}
                          {m.conversa && (
                            <Link href={`/app/inbox?id=${m.conversa}`} className="ml-1 underline">
                              {t("Conversa")} · {m.conversa.slice(0, 8)}
                            </Link>
                          )}
                          {m.fontes?.includes("atendimento_na_inbox") && (
                            <> · {t("Registros da Inbox")}</>
                          )}
                          {m.fontes?.includes("manual_do_produto") && (
                            <> · {t("Manual do produto")}</>
                          )}
                        </small>
                      </div>
                    )
                  }
                />
              ))}
            </div>
            <div className="shrink-0 px-2 pt-2 pb-3">
              {ocupado && (
                <p role="status" className="px-2 pb-2 text-sm">
                  {t("Processando")}
                </p>
              )}
              {aviso && (
                <p role="alert" className="px-2 pb-2 text-sm">
                  {aviso}
                </p>
              )}
              <form
                onSubmit={enviar}
                className="rounded-2xl border border-border bg-card px-3 py-2 shadow-lg sm:px-4 sm:py-3"
              >
                <textarea
                  ref={campo}
                  aria-label={t("Pedido para a IA")}
                  placeholder={t("Pergunte sobre esta tela...")}
                  value={texto}
                  maxLength={1500}
                  rows={2}
                  readOnly={ocupado}
                  onChange={(e) => escrever(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      e.currentTarget.form?.requestSubmit();
                    }
                  }}
                  className="block min-h-[46px] w-full resize-none bg-transparent text-base text-text outline-hidden placeholder:text-text-muted md:text-sm"
                />
                <div className="mt-1 flex items-center justify-between">
                  <div className="mr-1 flex min-w-0 gap-1">
                    {[false, true].map((modo) => (
                      <Button
                        type="button"
                        key={String(modo)}
                        size="sm"
                        variant={preparar === modo ? "secondary" : "ghost"}
                        className="h-auto min-h-11 min-w-0 shrink px-2 text-xs whitespace-normal aria-pressed:ring-1 aria-pressed:ring-current"
                        aria-pressed={preparar === modo}
                        disabled={ocupado}
                        onClick={() => {
                          if (modo === preparar) return;
                          permitirPreparo(modo);
                          conversar((itens) =>
                            itens.map((item) => ({
                              ...item,
                              proposta: undefined,
                            })),
                          );
                        }}
                      >
                        {modo ? t("Faça comigo") : t("Me oriente")}
                      </Button>
                    ))}
                  </div>
                  <Button
                    type="submit"
                    size="icon"
                    disabled={ocupado || !texto.trim()}
                    aria-label={ocupado ? t("Processando") : t("Enviar")}
                  >
                    <PaperPlaneTilt size={18} />
                  </Button>
                </div>
              </form>
            </div>
          </div>
        </section>
      )}
      {/* `z-40`, o andar da barra de abas: a conversa em tela cheia do celular
          (`z-[45]`, InboxLayout) cobre o botão como cobre a barra, e o composer
          e a última bolha ficam livres; diálogos e gavetas (`z-50`) também.
          Ali a entrada é a da vaga na barra da conversa (`VagaDoAssistente`). */}
      {vaga &&
        createPortal(
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="w-11 shrink-0 px-0"
            aria-expanded={aberta}
            aria-controls="conversa-global-operador"
            aria-label={t("Perguntar ao Assistente sobre esta conversa")}
            title={t("Perguntar ao Assistente sobre esta conversa")}
            onClick={aberta ? fechar : abrir}
          >
            <Robot size={18} aria-hidden />
          </Button>,
          vaga,
        )}
      <div
        ref={ancora}
        style={{ bottom: ASSISTENTE_FLUTUANTE.distancia }}
        className="fixed right-4 z-40 flex md:right-6"
      >
        <Button
          ref={botao}
          type="button"
          variant={aberta ? "secondary" : "primary"}
          aria-expanded={aberta}
          aria-controls="conversa-global-operador"
          aria-label={aberta ? t("Fechar Assistente do CRM") : t("Abrir Assistente do CRM")}
          onClick={aberta ? fechar : abrir}
          className={`h-11 rounded-full shadow-md ${ampliada ? "invisible" : ""} ${aberta ? "w-11 p-0" : "px-3"}`}
        >
          {aberta ? (
            <X size={20} />
          ) : (
            <>
              <Robot size={20} />
              <span className="hidden sm:inline">{t("Assistente do CRM")}</span>
            </>
          )}
        </Button>
      </div>
    </>
  );
}
