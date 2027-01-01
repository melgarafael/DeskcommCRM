"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { ArrowSquareOut, CaretDown, PaperPlaneTilt, Robot } from "@/lib/ui/icons";
import { AssistenteMensagem } from "./AssistenteMensagem";
import { useJanelaAssistenteCanvas } from "./useJanelaAssistenteCanvas";

export type SessaoDoEditor = { organizacao: string; usuario: string };
type Mensagem = { role: "user" | "assistant"; content: string };
type Resposta<T> = {
  data: {
    resposta: string;
    edicao: { descricao: string; rascunho: T } | null;
    expires_at: string | null;
  };
};

export function ChatDoEditor<T>({
  superficie,
  id,
  sessao,
  rascunho,
  aplicar,
  desfazerEdicao,
  iguais,
  aoFlutuar,
}: {
  superficie: "followup" | "automation" | "studio";
  aoFlutuar?: (aberta: boolean) => void;
  id: string | null;
  sessao: SessaoDoEditor;
  rascunho: T;
  aplicar: (valor: T) => void | boolean;
  desfazerEdicao?: (anterior: T) => boolean;
  iguais?: (a: T, b: T) => boolean;
}) {
  const t = useT();
  const {
    aberta: flutuante,
    posicao,
    painelRef,
    iniciarArraste,
    alternar,
  } = useJanelaAssistenteCanvas();
  const [aberto, abrir] = useState(false);
  const [texto, escrever] = useState("");
  const [mensagens, conversar] = useState<Mensagem[]>([]);
  const [pronto, preparar] = useState(!id);
  const [ocupado, aguardar] = useState(false);
  const [aviso, avisar] = useState("");
  const [tentativa, tentar] = useState(0);
  const [expira, expirar] = useState<string | null>(null);
  const [alteracao, propor] = useState<{ antes: T; depois: T; aplicada: boolean } | null>(null);
  const campo = useRef<HTMLTextAreaElement>(null);
  const pedido = useRef<AbortController | null>(null);
  const montado = useRef(false);
  useEffect(() => {
    aoFlutuar?.(aberto && flutuante);
  }, [aberto, flutuante, aoFlutuar]);
  const titulo =
    superficie === "studio"
      ? t("Assistente do Studio")
      : superficie === "followup"
        ? t("Assistente do fluxo")
        : t("Assistente da automação");

  useEffect(() => {
    montado.current = true;
    return () => {
      montado.current = false;
      pedido.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!aberto || pronto || !id) return;
    const controller = new AbortController();
    void apiClient
      .get<{ data: { messages: Mensagem[]; expires_at: string | null } }>(
        `/api/v1/assistente-gerencial/historico/${superficie}/${id}`,
        {
          signal: controller.signal,
          headers: { "X-Editor-Org": sessao.organizacao, "X-Editor-User": sessao.usuario },
        },
      )
      .then(({ data }) => {
        if (controller.signal.aborted) return;
        conversar(data.messages);
        expirar(data.expires_at);
        preparar(true);
        avisar("");
      })
      .catch(() => {
        if (!controller.signal.aborted) avisar(t("Não foi possível carregar a conversa anterior."));
      });
    return () => controller.abort();
  }, [aberto, pronto, id, superficie, sessao.organizacao, sessao.usuario, tentativa, t]);

  useEffect(() => {
    if (!expira) return;
    const timer = window.setTimeout(
      () => {
        conversar([]);
        propor(null);
        expirar(null);
      },
      Math.max(0, Date.parse(expira) - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [expira]);

  useEffect(() => {
    if (aberto && pronto) campo.current?.focus({ preventScroll: true });
  }, [aberto, pronto]);

  async function enviar(event: FormEvent) {
    event.preventDefault();
    const pergunta = texto.trim();
    if (!pronto || !pergunta || pedido.current) return;
    const controller = new AbortController();
    pedido.current = controller;
    const antes = structuredClone(rascunho);
    const proximas: Mensagem[] = [...mensagens, { role: "user" as const, content: pergunta }].slice(
      -12,
    );
    const fluxo = superficie === "followup";
    aguardar(true);
    avisar("");
    try {
      const { data } = await apiClient.post<Resposta<T>>(
        `/api/v1/assistente-gerencial/${superficie === "studio" ? "mapa" : fluxo ? "fluxo" : "automacao"}`,
        {
          ...(superficie === "studio"
            ? { espaco_id: id, mapa: antes }
            : fluxo
              ? { flow_id: id, grafo: antes }
              : { regra_id: id, ...antes }),
          organizacao_da_aba: sessao.organizacao,
          usuario_da_aba: sessao.usuario,
          mensagens: proximas,
        },
        { signal: controller.signal, timeoutMs: 120_000 },
      );
      if (!montado.current || controller.signal.aborted) return;
      conversar((atuais) =>
        [
          ...atuais,
          { role: "user" as const, content: pergunta },
          { role: "assistant" as const, content: data.resposta },
        ].slice(-12),
      );
      propor(data.edicao ? { antes, depois: data.edicao.rascunho, aplicada: false } : null);
      escrever("");
      if (data.expires_at) expirar(data.expires_at);
      else {
        expirar((prazo) => prazo ?? new Date(Date.now() + 86_400_000).toISOString());
        if (id) avisar(t("Não foi possível atualizar a conversa da IA."));
      }
    } catch (erro) {
      if (!controller.signal.aborted && montado.current)
        avisar(erro instanceof Error ? erro.message : t("Não consegui atender esta solicitação."));
    } finally {
      pedido.current = null;
      if (montado.current) aguardar(false);
    }
  }

  function aplicarOuDesfazer() {
    if (!alteracao || ocupado) return;
    const { antes, depois, aplicada } = alteracao;
    const esperado = aplicada ? depois : antes;
    const atual = iguais
      ? iguais(rascunho, esperado)
      : JSON.stringify(rascunho) === JSON.stringify(esperado);
    const alterar = aplicada && desfazerEdicao ? desfazerEdicao : aplicar;
    if (!atual || alterar(aplicada ? antes : depois) === false) {
      avisar(t("O rascunho mudou. Repita o pedido para usar a versão atual."));
      propor(null);
      return;
    }
    propor(aplicada ? null : { ...alteracao, aplicada: true });
    avisar(aplicada ? t("Última edição da IA desfeita.") : t("Rascunho atualizado · não salvo"));
  }

  const placeholder =
    superficie === "studio"
      ? t("Pergunte ou peça alterações no mapa...")
      : superficie === "followup"
        ? t("Pergunte ou peça alterações no fluxo...")
        : t("Pergunte ou peça alterações na automação...");
  const barra =
    "mx-auto w-full max-w-[510px] rounded-2xl border border-border bg-card py-2 pr-3 pl-1 shadow-lg sm:py-3 sm:pr-4 sm:pl-2";
  const posicaoDaBarra =
    "pointer-events-none absolute inset-x-0 bottom-16 z-20 px-11 sm:px-5 lg:bottom-5";

  const envio = (
    <Button
      type="submit"
      variant="primary"
      size="icon"
      aria-label={ocupado ? t("Processando") : t("Enviar")}
      disabled={ocupado || !pronto || !texto.trim()}
      className="shrink-0"
    >
      <PaperPlaneTilt size={18} aria-hidden />
    </Button>
  );

  if (!aberto) {
    return (
      <div className={posicaoDaBarra}>
        <form
          onSubmit={(event) => {
            abrir(true);
            void enviar(event);
          }}
          className={`${barra} pointer-events-auto flex min-w-0 items-center gap-2`}
        >
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={`${titulo}: ${texto || placeholder}`}
            aria-expanded={false}
            onClick={() => abrir(true)}
            className="min-w-0 flex-1 justify-start px-1 text-left text-sm font-normal text-text-muted hover:text-text"
          >
            <span className="truncate">{texto || placeholder}</span>
          </Button>
          {envio}
        </form>
      </div>
    );
  }

  return (
    <section
      aria-label={titulo}
      role={flutuante ? "dialog" : undefined}
      ref={painelRef}
      style={
        flutuante
          ? posicao
            ? { left: posicao.x, top: posicao.y }
            : { bottom: "9.5rem", right: "1.5rem" }
          : undefined
      }
      className={
        flutuante
          ? "pointer-events-auto fixed z-50 flex h-[min(630px,calc(100dvh-11rem))] min-h-0 w-[min(390px,calc(100vw-2rem))] flex-col overflow-hidden rounded-xl border border-border bg-card shadow-xl"
          : posicaoDaBarra
      }
    >
      {/* `@container`: o cabeçalho decide pela largura DESTA caixa, não da
          janela. A 1024px com o menu e o painel do nó abertos a conversa fica
          com ~145px, e um breakpoint de tela não enxerga isso: abaixo de 18rem
          os botões viram só ícone (o aria-label leva o texto) e o título trunca. */}
      <div
        className={
          flutuante
            ? "@container flex min-h-0 flex-1 flex-col bg-surface-elevated"
            : "@container pointer-events-auto mx-auto flex max-h-[min(64dvh,34rem)] w-full max-w-[510px] flex-col"
        }
      >
        <div
          className={
            flutuante
              ? "flex min-h-0 flex-1 flex-col"
              : "mb-3 flex max-h-[38dvh] min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-card text-sm shadow-lg"
          }
        >
          <div
            onPointerDown={flutuante ? iniciarArraste : undefined}
            className={`flex shrink-0 items-center justify-between gap-2 border-b border-border bg-card px-3 ${flutuante ? "cursor-grab touch-none py-2 select-none active:cursor-grabbing" : "py-1"}`}
          >
            <span className="flex min-w-0 items-center gap-2 text-sm font-medium text-text">
              {!flutuante && (
                <Robot
                  size={18}
                  className="hidden shrink-0 text-text-muted @min-[18rem]:block"
                  aria-hidden
                />
              )}
              <span className="min-w-0 truncate">{titulo}</span>
            </span>
            <div className="flex shrink-0 items-center gap-1">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={alternar}
                aria-label={
                  flutuante
                    ? t("Trazer conversa para a página")
                    : t("Abrir assistente em janela flutuante")
                }
                className="gap-1.5 px-2 text-text-muted"
              >
                <ArrowSquareOut size={17} aria-hidden />
                <span className="hidden @min-[18rem]:inline">
                  {flutuante ? t("Expandir") : t("Janela")}
                </span>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => abrir(false)}
                aria-label={t("Recolher conversa")}
                className="gap-1 px-2 text-text-muted"
              >
                <CaretDown size={16} aria-hidden />
                {!flutuante && <span className="hidden @min-[18rem]:inline">{t("Recolher")}</span>}
              </Button>
            </div>
          </div>
          <div className="min-h-0 overflow-y-auto overscroll-contain">
            <div role="log" aria-live="polite" className="space-y-4 px-3 py-3 empty:hidden sm:px-4">
              {mensagens.map((m, i) => (
                <AssistenteMensagem key={i} {...m} emJanela={flutuante} />
              ))}
            </div>
            {aviso && (
              <p role="status" className="px-3 py-2 text-sm">
                {aviso}
              </p>
            )}
            {!pronto && aviso && (
              <Button type="button" onClick={() => tentar((n) => n + 1)}>
                {t("Tentar de novo")}
              </Button>
            )}
            {alteracao && (
              <div className="px-3 pb-2">
                <Button
                  type="button"
                  variant="secondary"
                  disabled={ocupado}
                  onClick={aplicarOuDesfazer}
                >
                  {alteracao.aplicada
                    ? t("Desfazer última alteração da IA")
                    : t("Aplicar ao rascunho")}
                </Button>
              </div>
            )}
          </div>
        </div>
        <div className={flutuante ? "mt-auto shrink-0 px-2 pt-2 pb-3" : "shrink-0"}>
          <form
            onSubmit={enviar}
            className={
              flutuante
                ? "w-full rounded-2xl border border-border bg-card px-3 py-2 shadow-lg sm:px-4 sm:py-3"
                : barra
            }
          >
            <textarea
              ref={campo}
              aria-label={t("Pedido para a IA")}
              placeholder={placeholder}
              value={texto}
              disabled={ocupado || !pronto}
              onChange={(e) => escrever(e.target.value)}
              maxLength={1500}
              rows={2}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  e.currentTarget.form?.requestSubmit();
                }
              }}
              className="block max-h-32 min-h-[46px] w-full resize-none border-0 bg-transparent px-1 py-1 text-base leading-relaxed text-text outline-hidden placeholder:text-text-muted focus-visible:ring-0 disabled:opacity-55 md:text-sm"
            />
            <div className="mt-1 flex items-center justify-end gap-2">{envio}</div>
          </form>
        </div>
      </div>
    </section>
  );
}
