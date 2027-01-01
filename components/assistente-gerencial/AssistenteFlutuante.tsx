"use client";

import { useEffect, useRef, useState, type FormEvent, type MouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/button";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import { randomId } from "@/lib/random-id";
import { apiClient } from "@/lib/api/client";
import { ArrowSquareOut, ArrowsClockwise, PaperPlaneTilt, Robot, X } from "@/lib/ui/icons";
import { usePecaDoRodape, type PecaDoRodape } from "@/lib/ui/rodape-ocupado";
import { AssistenteMensagem } from "./AssistenteMensagem";
import { useJanelaAssistenteCanvas } from "./useJanelaAssistenteCanvas";
import { useVagaDoAssistente } from "./VagaDoAssistente";

import { pedidoEmMaos } from "@/components/trabalhadores/pedidoEmMaos";
import { TarefasDoAssistente } from "@/components/trabalhadores/TarefasDoAssistente";
import { RevisaoDoPrazo } from "./RevisaoDoPrazo";
import type { PropostaDePrazo } from "@/lib/assistente-gerencial/prazo-da-tarefa";
import { RevisaoDaTarefa } from "./RevisaoDaTarefa";
import { diaLocalDoPrazo } from "@/lib/tarefas/tipos";
import type { RascunhoDeTarefa } from "@/lib/assistente-gerencial/rascunho-de-tarefa";

import type { Referencia } from "@/lib/assistente-gerencial/investigar";

import { RevisaoDoPlano, type Revisao } from "./RevisaoDoPlano";
import type { Plano } from "@/lib/assistente-gerencial/plano";

type Mensagem = {
  revisao?: Revisao;
  referencias?: Referencia[];
  proposta?: { chave: string } & ({ tarefa: RascunhoDeTarefa } | { prazo: PropostaDePrazo });
  recibo?: boolean;
  vinculo?: string;
  role: "user" | "assistant";
  content: string;
  caminho: string;
  conversa: string | null;
  fontes?: string[];
  sugestoes?: string[];
  tela?: string;
};
// Identificador enviado pela rota. O rótulo traduzível do link é "Tarefas".
function acrescentar(anteriores: Mensagem[], nova: Mensagem, resposta: Mensagem) {
  const mensagens =
    resposta.revisao || resposta.proposta
      ? anteriores.map((m) =>
          m.revisao ? { ...m, revisao: { ...m.revisao, encerrado: true } } : m,
        )
      : anteriores;
  return [...mensagens, nova, resposta].slice(-12);
}
const FONTE_TAREFAS = "minhas_tarefas";
const rotulosDosMotivos = new Map([
  ["no_phone", "Faltou telefone"],
  ["no_contact", "Sem contato vinculado"],
  ["missing_config", "Configuração incompleta"],
  ["contact_blocked", "Contato bloqueado"],
  ["consent_declined", "Consentimento recusado"],
]);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Quando flutua no canto de baixo da tela, o botão é uma peça do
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
  temEquipe = false,
}: {
  organizacao: string;
  usuario: string;
  /** Módulo de trabalhadores ligado e pessoa gerente: a resposta pode virar tarefa da equipe. */
  temEquipe?: boolean;
}) {
  const t = useT();
  const tagIdioma = useTagDeIdioma();
  const pathname = usePathname();
  const parametros = useSearchParams();
  const idDaInbox = pathname === "/app/inbox" ? parametros?.get("id") : null;
  const conversaAtual = idDaInbox && uuid.test(idDaInbox) ? idDaInbox : null;
  const { aberta, alternar, painelRef, posicao, iniciarArraste } = useJanelaAssistenteCanvas();
  /** Quem é esta conversa para as tarefas que saem dela. Outra conversa, outro id. */
  const [idDaConversa, trocarConversa] = useState(randomId);
  // O link de volta da tarefa: abre a janela com o que saiu daquela conversa, sem mexer na que está em curso.
  const pedida = parametros?.get("assistente");
  const voltando = temEquipe && pedida && uuid.test(pedida) ? pedida : null;
  const [aberturaPedida, atenderAbertura] = useState<string | null>(null);
  if (voltando !== aberturaPedida) {
    atenderAbertura(voltando);
    if (voltando && !aberta) alternar();
  }
  const [ampliada, ampliar] = useState(false);
  const [texto, escrever] = useState("");
  const [historico, conversar] = useState<Mensagem[]>([]);
  const [expiraEm, expirar] = useState<number | null>(null);
  const [contextoAnterior, guardarContexto] = useState([pathname, conversaAtual].join(":"));
  const contexto = [pathname, conversaAtual].join(":");
  if (contexto !== contextoAnterior) {
    guardarContexto(contexto);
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
  const vaga = useVagaDoAssistente();
  const naBusca = vaga?.local === "busca";
  const rotulo = conversaAtual ? t("Perguntar ao Assistente sobre esta conversa") : t("Assistente do CRM");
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
  // Quem veio pelo link quer as tarefas daquela conversa, que ficam no começo.
  useEffect(() => {
    if (voltando && log.current) log.current.scrollTop = 0;
  }, [voltando]);
  function abrir(event: MouseEvent<HTMLElement>) {
    origem.current = event.currentTarget;
    alternar();
  }
  function fechar() {
    devolverFoco.current = true;
    ampliar(false);
    alternar();
  }
  /** Leva a pergunta como a pessoa escreveu. A conversa aberta vai como ligação, para o texto sumir com ela. */
  const ultimaPergunta = historico.findLast((m) => m.role === "user");
  function passarParaEquipe() {
    pedidoEmMaos.texto = ultimaPergunta?.content ?? "";
    pedidoEmMaos.assistente = {
      id: idDaConversa,
      caminho: ultimaPergunta?.caminho ?? pathname ?? "/app",
      ...(ultimaPergunta?.conversa ? { conversa_id: ultimaPergunta.conversa } : {}),
    };
    fechar();
  }
  useEffect(() => {
    if (expiraEm === null) return;
    const timer = window.setTimeout(
      () => {
        conversar([]);
        trocarConversa(randomId());
        expirar(null);
      },
      Math.max(0, expiraEm - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [expiraEm]);
  function concluirRevisao(m: Mensagem) {
    return (content: string, recibo: boolean, vinculo?: string) => {
      conversar((itens) =>
        itens.map((item) =>
          item === m ? { ...item, proposta: undefined, content, recibo, vinculo } : item,
        ),
      );
    };
  }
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
      const consulta = apiClient.post<{
        data: {
          resposta: string;
          referencias?: Referencia[];
          fontes: string[];
          tela: string;
          sugestoes?: string[];
          prazo?: PropostaDePrazo;
          tarefa?: RascunhoDeTarefa;
          plano?: Plano;
        };
      }>(
        "/api/v1/assistente-gerencial/conversa",
        {
          modo: "conversar",
          fuso_local: Intl.DateTimeFormat().resolvedOptions().timeZone,
          dia_local: diaLocalDoPrazo(new Date().toISOString()),
          organizacao_da_aba: organizacao,
          usuario_da_aba: usuario,
          caminho,
          conversa_id: conversa,
          mensagens,
        },
        { signal: controller.signal, timeoutMs: 120_000 },
      );
      const { data, recebidoEm } = await consulta.then(({ data }) => ({
        data,
        recebidoEm: Date.now(),
      }));
      if (controller.signal.aborted) return;
      const resposta: Mensagem = {
        ...nova,
        role: "assistant",
        content: data.resposta,
        fontes: data.fontes,
        referencias: data.referencias,
        sugestoes: data.sugestoes,
        tela: data.tela,
        revisao: data.plano ? { plano: data.plano } : undefined,
        proposta:
          data.prazo
            ? { prazo: data.prazo, chave: randomId() }
            : data.tarefa
              ? { tarefa: data.tarefa, chave: randomId() }
              : undefined,
      };
      const vigente = expiraEm !== null && expiraEm > recebidoEm;
      conversar((anteriores) => acrescentar(vigente ? anteriores : [], nova, resposta));
      if (!vigente) expirar(recebidoEm + 86_400_000);
      escrever("");
    } catch (erro) {
      if (!controller.signal.aborted)
        avisar(erro instanceof Error ? erro.message : t("Não consegui atender esta solicitação."));
    } finally {
      pedido.current = null;
      if (!controller.signal.aborted) aguardar(false);
    }
  }
  if (pathname?.startsWith("/app/assistente/")) return null;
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
                    left: `clamp(8px,${posicao.x}px,calc(100% - min(390px,100% - 2rem) - 8px))`,
                    top: `clamp(8px,${posicao.y}px,calc(100dvh - ${ALTURA_DA_JANELA} - 8px))`,
                    height: ALTURA_DA_JANELA,
                  }
                : {
                    bottom: `calc(${BASE} + 3.5rem)`,
                    right: "clamp(1rem, 4vw, 1.5rem)",
                    height: ALTURA_DA_JANELA,
                  }
          }
          className={`fixed z-50 flex min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-card shadow-xl ${ampliada ? "inset-3 sm:inset-8" : "w-[min(390px,calc(100%-2rem))]"}`}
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
                  trocarConversa(randomId());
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
              {voltando && voltando !== idDaConversa ? (
                <>
                  <p className="text-sm text-text-muted">
                    {t("Esta é uma conversa antiga, e as mensagens dela não ficam guardadas. Aqui estão as tarefas que saíram dela.")}
                  </p>
                  <TarefasDoAssistente conversa={voltando} aoAbrir={fechar} />
                </>
              ) : null}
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
                        {!ocupado &&
                          i === historico.length - 1 &&
                          m.proposta &&
                          m.caminho === pathname &&
                          m.conversa === conversaAtual &&
                          ("prazo" in m.proposta ? (
                            <RevisaoDoPrazo
                              key={m.proposta.chave}
                              proposta={m.proposta.prazo}
                              organizacao={organizacao}
                              usuario={usuario}
                              concluir={concluirRevisao(m)}
                            />
                          ) : (
                            <RevisaoDaTarefa
                              key={m.proposta.chave}
                              proposta={m.proposta.tarefa}
                              chave={m.proposta.chave}
                              organizacao={organizacao}
                              usuario={usuario}
                              concluir={concluirRevisao(m)}
                            />
                          ))}
                        {m.proposta && "tarefa" in m.proposta && (
                          <p className="mt-1 text-sm text-text-muted">
                            {t(
                              "O horário da tarefa é o prazo. Os avisos seguem as preferências do responsável.",
                            )}
                          </p>
                        )}
                        {m.revisao && (
                          <RevisaoDoPlano
                            key={m.revisao.plano.dados.id}
                            revisao={m.revisao}
                            ativa={!ocupado && m.caminho === pathname && m.conversa === conversaAtual}
                            contexto={JSON.stringify([pathname, conversaAtual])}
                            atualizar={(revisao) =>
                              conversar((itens) =>
                                itens.map((item) =>
                                  item.revisao?.plano.assinatura === revisao.plano.assinatura ||
                                  (item.revisao?.plano.dados.id === revisao.plano.dados.id &&
                                    item.revisao.plano.dados.conferidos.length <
                                      revisao.plano.dados.conferidos.length)
                                    ? {
                                        ...item,
                                        revisao: {
                                          ...revisao,
                                          encerrado: item.revisao?.encerrado || revisao.encerrado,
                                        },
                                        content:
                                          revisao.plano.dados.conferidos.length ===
                                          revisao.plano.dados.passos.length
                                            ? t("Plano conferido.")
                                            : item.content,
                                      }
                                    : item,
                                ),
                              )
                            }
                          />
                        )}
                        {m.vinculo && <p className="text-sm break-words">{m.vinculo}</p>}
                        {temEquipe && !ocupado && i === historico.length - 1 && !m.recibo && !m.proposta && !m.revisao && (
                          <Button asChild variant="outline" size="sm" className="mt-2 min-h-11">
                            <Link
                              href={`/app/trabalhadores/nova?tipo=investigar${m.conversa ? `&vinculo=conversa&alvo=${m.conversa}` : ""}`}
                              onClick={passarParaEquipe}
                            >
                              {t("Passar para a equipe de IA")}
                            </Link>
                          </Button>
                        )}
                        {m.recibo && (
                          <Link className="underline" href="/app/tasks">
                            {t("Tarefas")}
                          </Link>
                        )}
                        {m.revisao && Boolean(m.referencias?.length) && (
                          <small>{t("Consulta antes da confirmação")}</small>
                        )}
                        {m.referencias?.map((fonte, indice) => (
                          <div key={indice} className="mt-1 text-xs break-words">
                            {!fonte.em && (
                              <Link href={fonte.href} prefetch={false} className="underline">
                                {fonte.estado ? fonte.nome : t(fonte.nome)}
                              </Link>
                            )}
                            {fonte.estado && (
                              <>
                                {fonte.em ? fonte.nome : ""} · {t(fonte.estado)}
                              </>
                            )}
                            {fonte.em && (
                              <>
                                {" "}
                                ·{" "}
                                <time dateTime={fonte.em}>
                                  {new Date(fonte.em).toLocaleString(tagIdioma, {
                                    timeZoneName: "short",
                                  })}
                                </time>
                              </>
                            )}
                            {fonte.motivos?.map((motivo) => (
                              <div key={motivo.ordem}>
                                {t("Ação")} {motivo.ordem} ·{" "}
                                {t(rotulosDosMotivos.get(motivo.codigo) ?? motivo.codigo)}
                              </div>
                            ))}
                          </div>
                        ))}
                        {(m.caminho !== pathname || m.conversa !== conversaAtual) &&
                          historico[i - 1]?.role === "user" &&
                          !ocupado &&
                          !texto && (
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              className="mt-2 h-auto min-h-11 max-w-full whitespace-normal"
                              onClick={() => {
                                escrever(historico[i - 1]?.content ?? "");
                                campo.current?.focus();
                              }}
                            >
                              {t("Usar pedido na tela atual")}
                            </Button>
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
                          {m.fontes?.includes("lembretes_de_tarefa") && (
                            <>
                              {" "}
                              ·{" "}
                              <Link href="/app/settings/notifications" className="underline">
                                {t("Lembretes de tarefa")}
                              </Link>
                            </>
                          )}
                          {m.fontes?.includes(FONTE_TAREFAS) && (
                            <>
                              {" "}
                              ·{" "}
                              <Link href="/app/tasks?assigned_to=me" className="underline">
                                {t("Tarefas")}
                              </Link>
                            </>
                          )}
                          {m.fontes?.includes("alertas") && (
                            <>
                              {" "}
                              ·{" "}
                              <Link href="/app/ai/inbox" className="underline">
                                {t("Alertas")}
                              </Link>
                            </>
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
              {temEquipe ? <TarefasDoAssistente conversa={idDaConversa} aoAbrir={fechar} /> : null}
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
                  placeholder={t("Descreva o que quer fazer ou o que deu errado...")}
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
                <div className="mt-1 flex items-center justify-end">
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
      {vaga &&
        createPortal(
          <Button
            type="button"
            variant="ghost"
            size="sm"
            ref={naBusca ? botao : undefined}
            className={naBusca ? "h-11 w-11 shrink-0 px-0 lg:h-9 lg:w-9" : "w-11 shrink-0 px-0"}
            aria-expanded={aberta}
            aria-controls="conversa-global-operador"
            aria-label={rotulo}
            title={rotulo}
            onClick={aberta ? fechar : abrir}
          >
            <Robot size={18} aria-hidden />
          </Button>,
          vaga.elemento,
        )}
      {!naBusca && (
        <AncoraFlutuante>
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
        </AncoraFlutuante>
      )}
    </>
  );
}

// Esconder o botão por CSS manteria a altura declarada no rodapé. A reserva
// acompanha a montagem da âncora, sem desmontar a janela nem perder o histórico.
function AncoraFlutuante({ children }: { children: ReactNode }) {
  const ancora = usePecaDoRodape(ASSISTENTE_FLUTUANTE);
  return (
    <div
      ref={ancora}
      style={{ bottom: ASSISTENTE_FLUTUANTE.distancia }}
      className="fixed right-4 z-40 flex md:right-6"
    >
      {children}
    </div>
  );
}
