"use client";

import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type FormEvent,
  type MouseEvent,
} from "react";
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

import { RevisaoDoPrazo } from "./RevisaoDoPrazo";
import type { PropostaDePrazo } from "@/lib/assistente-gerencial/prazo-da-tarefa";
import { RevisaoDaTarefa } from "./RevisaoDaTarefa";
import { diaLocalDoPrazo } from "@/lib/tarefas/tipos";
import type { RascunhoDeTarefa } from "@/lib/assistente-gerencial/rascunho-de-tarefa";

import type { Referencia } from "@/lib/assistente-gerencial/investigar";

import { RevisoesSalvas } from "./RevisoesSalvas";
import { RevisaoDoPlano, type Revisao } from "./RevisaoDoPlano";
import type { Plano } from "@/lib/assistente-gerencial/plano";

import { temProxima } from "@/lib/assistente-gerencial/jornada";

type Mensagem = {
  prepararSeguinte?: boolean;
  continuarDe?: string;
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
function acrescentar(anteriores: Mensagem[], nova: Mensagem | null, resposta: Mensagem) {
  const mensagens =
    resposta.revisao || resposta.proposta
      ? anteriores
          .filter(
            (m) =>
              !resposta.revisao || m.revisao?.plano.dados.id !== resposta.revisao.plano.dados.id,
          )
          .map((m) => (m.revisao ? { ...m, revisao: { ...m.revisao, encerrado: true } } : m))
      : anteriores;
  return [...mensagens, ...(nova ? [nova] : []), resposta].slice(-12);
}
const FONTE_TAREFAS = "minhas_tarefas";
const rotulosDosMotivos = new Map([
  ["sem_dono", "Faltou um responsável para a tarefa"],
  ["titulo_vazio", "O título da tarefa ficou vazio"],
  ["missing_input", "Faltaram dados para executar a ação"],
  ["no_target", "A ação ficou sem destino"],
  ["no_phone", "Faltou telefone"],
  ["no_contact", "Sem contato vinculado"],
  ["missing_config", "Configuração incompleta"],
  ["contact_blocked", "Contato bloqueado"],
  ["consent_declined", "Consentimento recusado"],
]);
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
  esboco,
  studio,
  organizacao,
  usuario,
}: {
  esboco?: () => string;
  studio?: { id: string; versao: string };
  organizacao: string;
  usuario: string;
}) {
  const t = useT();
  const tagIdioma = useTagDeIdioma();
  const pathname = usePathname();
  const parametros = useSearchParams();
  const idDaInbox = pathname === "/app/inbox" ? parametros?.get("id") : null;
  const conversaAtual = idDaInbox && uuid.test(idDaInbox) ? idDaInbox : null;
  const { aberta, alternar, painelRef, posicao, iniciarArraste } = useJanelaAssistenteCanvas();
  const [ampliada, ampliar] = useState(false);
  const [texto, escrever] = useState("");
  const [historico, conversar] = useState<Mensagem[]>([]);
  const [reinicio, reiniciar] = useState(0);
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
    if (!log.current) return;
    const lote = historico.at(-1)?.revisao?.plano.dados.revisoes_do_pedido;
    if (lote) {
      const pendente = historico.find(
        (m) =>
          m.revisao &&
          lote.includes(m.revisao.plano.dados.id) &&
          !m.revisao.encerrado &&
          m.revisao.plano.dados.conferidos.length < m.revisao.plano.dados.passos.length,
      );
      if (pendente?.revisao) {
        const alvo = log.current.querySelector<HTMLElement>(
          '[data-revisao="' + pendente.revisao.plano.dados.id + '"]',
        );
        if (alvo) {
          log.current.scrollTop +=
            alvo.getBoundingClientRect().top - log.current.getBoundingClientRect().top;
          return;
        }
      }
    }
    log.current.scrollTop = log.current.scrollHeight;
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
  function concluirRevisao(m: Mensagem) {
    return (content: string, recibo: boolean, vinculo?: string) => {
      conversar((itens) =>
        itens.map((item) =>
          item === m ? { ...item, proposta: undefined, content, recibo, vinculo } : item,
        ),
      );
    };
  }
  const ultimaTentativa = useRef<string | null>(null);
  const ultima = historico.at(-1);
  const mesmaTela = ultima?.caminho === pathname && ultima.conversa === conversaAtual;
  async function enviar(event: FormEvent) {
    event.preventDefault();
    const anterior = mesmaTela && expiraEm ? ultima?.continuarDe : undefined;
    await perguntar(texto.trim(), anterior);
  }
  async function perguntar(pergunta: string, anterior?: string, automatica = false) {
    if (!pergunta || pedido.current) return;
    const caminho = pathname ?? "/app";
    const conversa = conversaAtual;
    const nova: Mensagem = { role: "user", content: pergunta, caminho, conversa };
    const recentes = [
      ...historico.filter(
        (m) =>
          expiraEm !== null &&
          expiraEm > Date.now() &&
          m.caminho === caminho &&
          m.conversa === conversa,
      ),
      nova,
    ].slice(-12);
    // Uma continuação precisa partir da última resposta ainda vigente nesta tela.
    const origemDaParte = recentes.at(-2);
    if (
      anterior &&
      origemDaParte?.continuarDe !== anterior &&
      origemDaParte?.revisao?.plano.dados.id !== anterior
    )
      return;
    const mensagens = recentes.map(({ role, content, sugestoes }) => ({
      role,
      content: (role === "assistant" && sugestoes?.length
        ? [content, ...sugestoes.map((opcao, indice) => `${indice + 1}. ${opcao}`)].join("\n")
        : content
      ).slice(0, 2000),
    }));
    const diagnostico = [...recentes].reverse().find((m) => m.fontes?.includes("rotina_na_inbox"));
    const regras = new Set(
      diagnostico?.referencias?.flatMap((r) => {
        const id = /^\/app\/webhooks\/automacoes\/([\w-]+)$/.exec(r.href)?.[1];
        return id && uuid.test(id) ? [id] : [];
      }),
    );
    const alvos = new Set(
      diagnostico?.referencias
        ?.filter((r) => r.estado === "Pausado por uma pessoa")
        .map((r) => /^\/app\/ai\/followups\/enrollments\/([\w-]+)$/.exec(r.href)?.[1])
        .filter((id) => id && uuid.test(id)),
    );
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
          continuar_de?: string;
          demais_revisoes?: Plano[];
          revisao_recuperada?: Pick<Revisao, "incerto" | "alterados">;
        };
      }>(
        "/api/v1/assistente-gerencial/conversa",
        {
          modo: esboco && !studio ? "orientar" : "conversar",
          ...(studio && { studio }),
          ...(anterior ? { continuar_de: anterior } : {}),
          fuso_local: Intl.DateTimeFormat().resolvedOptions().timeZone,
          dia_local: diaLocalDoPrazo(new Date().toISOString()),
          organizacao_da_aba: organizacao,
          usuario_da_aba: usuario,
          caminho,
          conversa_id: conversa,
          regras_do_diagnostico: [...regras].slice(0, 16),
          acompanhamento_da_aba: alvos.size === 1 ? [...alvos][0] : null,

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
        continuarDe: data.continuar_de,
        fontes: data.fontes,
        referencias: data.referencias,
        sugestoes: data.sugestoes,
        tela: data.tela,
        revisao: data.plano ? { plano: data.plano, ...data.revisao_recuperada } : undefined,
        proposta: data.prazo
          ? { prazo: data.prazo, chave: randomId() }
          : data.tarefa
            ? { tarefa: data.tarefa, chave: randomId() }
            : undefined,
      };
      const vigente = expiraEm !== null && expiraEm > recebidoEm;
      conversar((anteriores) => {
        const itens = acrescentar(vigente ? anteriores : [], automatica ? null : nova, resposta);
        const complementares: Mensagem[] = data.plano
          ? (data.demais_revisoes ?? []).map((plano, i) => ({
              ...nova,
              role: "assistant",
              content: t("Revisão") + " " + (i + 2),
              revisao: { plano },
            }))
          : [];
        return [...itens, ...complementares].slice(-12);
      });
      if (!vigente) expirar(recebidoEm + 86_400_000);
      if (!automatica) escrever("");
    } catch (erro) {
      if (!controller.signal.aborted)
        avisar(erro instanceof Error ? erro.message : t("Não consegui atender esta solicitação."));
    } finally {
      pedido.current = null;
      if (!controller.signal.aborted) aguardar(false);
    }
  }
  const prepararSeguinte = useEffectEvent((id: string) => {
    void perguntar(t("Prepare a próxima parte para revisão."), id, true);
  });
  useEffect(() => {
    const id = ultima?.revisao?.plano.dados.id;
    if (!id || !ultima?.prepararSeguinte || pedido.current || ultimaTentativa.current === id)
      return;
    ultimaTentativa.current = id;
    // Uma única tentativa automática. Um erro, outra tela ou uma pergunta
    // já digitada deixam a decisão de prosseguir com a pessoa.
    if (mesmaTela && aberta && !ocupado && !texto && expiraEm) prepararSeguinte(id);
  }, [ultima, mesmaTela, aberta, ocupado, texto, expiraEm]);

  if (!esboco && pathname?.startsWith("/app/assistente/")) return null;
  const janela = (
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
                  reiniciar((n) => n + 1);
                  expirar(null);
                  escrever(esboco?.() ?? "");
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
                  content={
                    m.revisao?.saldo === "conferido" || m.revisao?.saldo === "rever"
                      ? t("Revisão")
                      : m.content
                  }
                  emJanela
                  rodape={
                    m.role === "assistant" && (
                      <div>
                        {m.continuarDe && i === historico.length - 1 && mesmaTela && !ocupado && (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() =>
                              conversar((itens) =>
                                itens.map((item) =>
                                  item === m ? { ...item, continuarDe: undefined } : item,
                                ),
                              )
                            }
                          >
                            {t("Sair deste objetivo")}
                          </Button>
                        )}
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
                            relacionadas={historico.flatMap((item) =>
                              item.revisao &&
                              item !== m &&
                              m.revisao?.plano.dados.revisoes_do_pedido?.includes(
                                item.revisao.plano.dados.id,
                              )
                                ? [item.revisao]
                                : [],
                            )}
                            ativa={
                              !ocupado && m.caminho === pathname && m.conversa === conversaAtual
                            }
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
                                        prepararSeguinte:
                                          !item.revisao?.encerrado &&
                                          !revisao.encerrado &&
                                          !revisao.incerto &&
                                          !revisao.erro &&
                                          revisao.saldo !== "rever" &&
                                          revisao.automatico !== false &&
                                          temProxima(revisao.plano.dados.jornada) &&
                                          revisao.plano.dados.conferidos.length ===
                                            revisao.plano.dados.passos.length,
                                        revisao: {
                                          ...revisao,
                                          encerrado: item.revisao?.encerrado || revisao.encerrado,
                                        },
                                        content:
                                          revisao.plano.dados.conferidos.length ===
                                          revisao.plano.dados.passos.length
                                            ? revisao.saldo === "rever"
                                              ? t(
                                                  "Há um resultado que precisa de atenção. Confira os registros antes de prosseguir. Não repita os passos já gravados.",
                                                )
                                              : revisao.saldo === "pendente"
                                                ? t("Parte conferida.")
                                                : revisao.saldo === "conferido"
                                                  ? t(
                                                      "Conferi os resultados de todos os passos propostos.",
                                                    )
                                                  : revisao.plano.dados.jornada
                                                    ? t("Parte conferida.")
                                                    : t("Plano conferido.")
                                            : item.content,
                                      }
                                    : revisao.saldo &&
                                        item.revisao?.saldo === "pendente" &&
                                        revisao.plano.dados.revisoes_do_pedido?.includes(
                                          item.revisao.plano.dados.id,
                                        )
                                      ? {
                                          ...item,
                                          revisao: { ...item.revisao, saldo: undefined },
                                        }
                                      : item,
                                ),
                              )
                            }
                          />
                        )}
                        {m.revisao &&
                          !m.revisao.encerrado &&
                          !m.revisao.incerto &&
                          m.revisao.saldo !== "rever" &&
                          temProxima(m.revisao.plano.dados.jornada) &&
                          m.revisao.plano.dados.conferidos.length ===
                            m.revisao.plano.dados.passos.length &&
                          i === historico.length - 1 &&
                          mesmaTela &&
                          !ocupado &&
                          !texto && (
                            <Button
                              type="button"
                              size="sm"
                              variant="secondary"
                              className="mt-2 min-h-11"
                              onClick={() =>
                                void perguntar(
                                  t("Prepare a próxima parte para revisão."),
                                  m.revisao!.plano.dados.id,
                                  true,
                                )
                              }
                            >
                              {t("Preparar próxima parte")}
                            </Button>
                          )}
                        {m.vinculo && <p className="text-sm break-words">{m.vinculo}</p>}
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
                              <Link
                                href={fonte.href}
                                {...(fonte.abrirEmOutraAba
                                  ? { target: "_blank", rel: "noopener noreferrer" }
                                  : {})}
                                prefetch={false}
                                className="underline"
                              >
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
              {!ocupado && (
                <RevisoesSalvas
                  key={JSON.stringify([contexto, organizacao, usuario, reinicio])}
                  organizacao={organizacao}
                  usuario={usuario}
                  abrir={(revisao) => {
                    const agora = Date.now();
                    const vigente = expiraEm !== null && expiraEm > agora;
                    conversar((itens) => {
                      const mensagem: Mensagem = {
                        role: "assistant",
                        content: t("Revisão recuperada. Confira os passos."),
                        revisao,
                        caminho: pathname ?? "/app",
                        conversa: conversaAtual,
                      };
                      return acrescentar(vigente ? itens : [], null, mensagem);
                    });
                    if (!vigente) expirar(agora + 86_400_000);
                  }}
                />
              )}
              <form
                onSubmit={enviar}
                className="rounded-2xl border border-border bg-card px-3 py-2 shadow-lg sm:px-4 sm:py-3"
              >
                {esboco && (
                  <p className="mb-2 text-xs text-text-muted">
                    {studio
                      ? t(
                          "Apenas os títulos abaixo entram como referência. Descreva o que deseja configurar.",
                        )
                      : t("Salve o mapa para preparar mudanças. Por enquanto, posso orientar.")}
                  </p>
                )}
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
    </>
  );
  return (
    <>
      {esboco && aberta ? createPortal(janela, document.body) : janela}
      {/* `z-40`, o andar da barra de abas: a conversa em tela cheia do celular
          (`z-[45]`, InboxLayout) cobre o botão como cobre a barra, e o composer
          e a última bolha ficam livres; diálogos e gavetas (`z-50`) também.
          Ali a entrada é a da vaga na barra da conversa (`VagaDoAssistente`). */}
      {!esboco &&
        vaga &&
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
      {esboco ? (
        <Button
          variant="outline"
          size="sm"
          type="button"
          ref={botao}
          aria-expanded={aberta}
          aria-controls="conversa-global-operador"
          className="shrink-0 bg-surface"
          onClick={(e) => {
            if (aberta) {
              fechar();
              return;
            }
            if (!texto && !historico.length) escrever(esboco());
            abrir(e);
          }}
        >
          <Robot size={16} />
          {t("Planejar no CRM")}
        </Button>
      ) : (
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
      )}
    </>
  );
}
