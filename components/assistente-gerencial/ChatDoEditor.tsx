"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { ArrowSquareOut, CaretDown, Robot } from "@/lib/ui/icons";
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
  iguais,
}: {
  superficie: "followup" | "automation";
  id: string | null;
  sessao: SessaoDoEditor;
  rascunho: T;
  aplicar: (valor: T) => void;
  iguais?: (a: T, b: T) => boolean;
}) {
  const t = useT();
  const { aberta: flutuante, posicao, painelRef, iniciarArraste, alternar } = useJanelaAssistenteCanvas();
  const [aberto, abrir] = useState(false);
  const [texto, escrever] = useState("");
  const [mensagens, conversar] = useState<Mensagem[]>([]);
  const [pronto, preparar] = useState(!id);
  const [ocupado, aguardar] = useState(false);
  const [aviso, avisar] = useState("");
  const [tentativa, tentar] = useState(0);
  const [expira, expirar] = useState<string | null>(null);
  const [alteracao, propor] = useState<{ antes: T; depois: T; aplicada: boolean } | null>(null);
  const pedido = useRef<AbortController | null>(null);
  const montado = useRef(false);
  const titulo =
    superficie === "followup" ? t("Assistente do fluxo") : t("Assistente da automação");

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
        `/api/v1/assistente-gerencial/${fluxo ? "fluxo" : "automacao"}`,
        {
          ...(fluxo ? { flow_id: id, grafo: antes } : { regra_id: id, ...antes }),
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
    if (!atual) {
      avisar(t("O rascunho mudou. Repita o pedido para usar a versão atual."));
      propor(null);
      return;
    }
    aplicar(aplicada ? antes : depois);
    propor(aplicada ? null : { ...alteracao, aplicada: true });
    avisar(aplicada ? t("Última edição da IA desfeita.") : t("Rascunho atualizado · não salvo"));
  }

  if (!aberto)
    return (
      <Button
        type="button"
        variant="secondary"
        size="sm"
        onClick={() => abrir(true)}
        aria-expanded={false}
        className="absolute right-3 bottom-16 z-10 gap-2 shadow-xs lg:bottom-3"
      >
        <Robot size={18} aria-hidden />
        {titulo}
      </Button>
    );
  return (
    <section
      aria-label={titulo}
      ref={painelRef}
      style={
        flutuante ? { left: posicao?.x ?? 12, top: posicao?.y ?? 80 } : undefined
      }
      className={`flex max-h-[min(65dvh,30rem)] min-w-0 flex-col gap-2 rounded-xl border border-border bg-card p-3 text-sm shadow-lg ${
        flutuante
          ? "fixed z-50 w-[min(24rem,calc(100vw-1.5rem))]"
          : "absolute inset-x-2 bottom-16 z-20 mx-auto max-w-[28rem] lg:bottom-3"
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <strong
          onPointerDown={flutuante ? iniciarArraste : undefined}
          className={flutuante ? "grow cursor-grab touch-none select-none" : "grow"}
        >
          {titulo}
        </strong>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          aria-label={
            flutuante
              ? t("Trazer conversa para a página")
              : t("Abrir assistente em janela flutuante")
          }
          onClick={alternar}
        >
          <ArrowSquareOut size={18} />
        </Button>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          aria-label={t("Recolher conversa")}
          onClick={() => abrir(false)}
        >
          <CaretDown size={18} />
        </Button>
      </div>
      <div role="log" aria-live="polite" className="min-h-0 space-y-2 overflow-y-auto">
        {mensagens.map((m, i) => (
          <AssistenteMensagem key={i} {...m} />
        ))}
      </div>
      {aviso && <p role="status">{aviso}</p>}
      {!pronto && aviso && (
        <Button type="button" onClick={() => tentar((n) => n + 1)}>
          {t("Tentar de novo")}
        </Button>
      )}
      {alteracao && (
        <Button type="button" variant="secondary" disabled={ocupado} onClick={aplicarOuDesfazer}>
          {alteracao.aplicada ? t("Desfazer última alteração da IA") : t("Aplicar ao rascunho")}
        </Button>
      )}
      <form onSubmit={enviar} className="flex items-end gap-2">
        <textarea
          aria-label={t("Pedido para a IA")}
          placeholder={t("Pergunte ou peça alterações no rascunho...")}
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
          className="min-w-0 flex-1 resize-none rounded-md border bg-background p-2"
        />
        <Button type="submit" size="sm" disabled={ocupado || !pronto || !texto.trim()}>
          {ocupado ? t("Processando") : t("Enviar")}
        </Button>
      </form>
    </section>
  );
}
