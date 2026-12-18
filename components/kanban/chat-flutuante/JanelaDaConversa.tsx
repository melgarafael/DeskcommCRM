"use client";
import Link from "next/link";
import { useEffect, useRef, useState, type MutableRefObject } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { ChatThread } from "@/components/inbox/ChatThread";
import {
  Composer,
  type ComposerHandle,
  type RascunhoDoComposer,
} from "@/components/inbox/Composer";
import { JanelaFechadaAviso } from "@/components/inbox/JanelaFechadaAviso";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/auth/AuthProvider";
import { useT } from "@/hooks/i18n/useT";
import { isNotFound, useConversation } from "@/hooks/inbox/useConversation";
import { useClaimConversation } from "@/hooks/inbox/useClaimConversation";
import { useMarkAsRead } from "@/hooks/inbox/useMarkAsRead";
import { useParticipantesDaConversa } from "@/hooks/inbox/useParticipantesDaConversa";
import { phoneForDisplay } from "@/lib/channels/phone-variants";
import { rotuloParaAEquipe } from "@/lib/contacts/rotulo-do-contato";
import { travasDoComposer } from "@/lib/inbox/travas-do-composer";
import type { Message } from "@/lib/types/messaging";
import { ArrowSquareOut, CaretUp, Minus, Phone, X } from "@/lib/ui/icons";
import { cn } from "@/lib/utils";

/**
 * A janela da conversa, ancorada no canto inferior direito do quadro.
 *
 * Monta o fio e o compositor do Inbox — nenhum dos dois foi copiado. O que esta
 * janela acrescenta é só a moldura: cabeçalho (nome e número), minimizar,
 * fechar e a porta para a conversa completa no Inbox.
 *
 * Minimizar ESCONDE o corpo, não o desmonta: o texto digitado, o áudio gravado
 * e os anexos escolhidos continuam no compositor quando a janela volta. E,
 * minimizada, a conversa não é marcada como lida — ninguém leu o que não está
 * à vista.
 */
export function JanelaDaConversa({
  conversationId,
  pipelineId,
  composerRef,
  rascunhoGuardado,
  minimizada,
  onAlternarMinimizada,
  onFechar,
}: {
  conversationId: string;
  /** O quadro a reler ao fechar: a prévia e o "sem ler" do card mudam com a conversa. */
  pipelineId: string;
  composerRef: MutableRefObject<ComposerHandle | null>;
  rascunhoGuardado: RascunhoDoComposer | null;
  minimizada: boolean;
  onAlternarMinimizada: () => void;
  onFechar: () => void;
}) {
  const t = useT();
  const qc = useQueryClient();
  const { user, activeOrg } = useAuth();
  const consulta = useConversation(conversationId, true, activeOrg?.orgId ?? undefined);
  const conversa = consulta.data ?? null;
  const participantes = useParticipantesDaConversa(conversa?.id ?? "");
  const participaDoAtendimento = participantes.data?.some((p) => p.user_id === user.id) === true;
  const [respondendo, setRespondendo] = useState<Message | null>(null);
  const assumir = useClaimConversation();

  // O mesmo relógio do Inbox: a janela de 24h vence com a janela aberta.
  const [agora, setAgora] = useState(() => new Date());
  useEffect(() => {
    const relogio = setInterval(() => setAgora(new Date()), 30_000);
    return () => clearInterval(relogio);
  }, []);

  useMarkAsRead(
    minimizada ? null : (conversa?.id ?? null),
    conversa?.unread_count_for_assignee ?? 0,
  );

  // Ao abrir, o cursor vai para a resposta — quem clicou na prévia quer escrever.
  // Só uma vez por conversa, e só se ninguém já pôs o foco em outro lugar.
  const focou = useRef(false);
  useEffect(() => {
    if (!conversa || minimizada || focou.current) return;
    focou.current = true;
    composerRef.current?.focus();
  }, [conversa, minimizada, composerRef]);

  const travas = travasDoComposer(conversa, {
    agora,
    t,
    usuarioId: user.id,
    suporteSomenteLeitura: user.support?.access_mode === "support_readonly",
    bloquearAteAssumir: activeOrg?.interface_settings?.bloquearAteAssumir,
    participaDoAtendimento,
  });

  const contato = conversa?.contacts ?? null;
  const nome = conversa ? rotuloParaAEquipe(contato, t) : t("Conversa");
  const telefone = contato?.phone_number ? phoneForDisplay(contato.phone_number) : null;
  const provider = conversa?.channel_sessions?.provider ?? null;
  const naoAchou = !consulta.isPending && !conversa && isNotFound(consulta.error);
  const falhou = !consulta.isPending && !conversa && !naoAchou;
  const hrefDoInbox = `/app/inbox?id=${conversationId}`;

  const identificacao = (
    <>
      <p className="truncate text-sm font-semibold text-text" data-testid="chat-flutuante-nome">
        {nome}
      </p>
      {telefone && (
        <p
          className="flex items-center gap-1 truncate text-xs text-muted-foreground tabular-nums"
          data-testid="chat-flutuante-telefone"
        >
          <Phone size={11} weight="regular" aria-hidden /> {telefone}
        </p>
      )}
    </>
  );

  return (
    <section
      role="dialog"
      aria-modal="false"
      aria-label={`${t("Conversa com")} ${nome}`}
      data-testid="chat-flutuante"
      data-minimizada={minimizada ? "sim" : "nao"}
      className={cn(
        // z-40: acima do quadro e da barra de lote, ABAIXO dos diálogos e menus
        // (z-50) — o emoji, as respostas rápidas e o dossiê abrem por cima dela.
        // O fundo sobe por `--rodape-ocupado` (lib/ui/rodape-ocupado.tsx): no
        // celular a barra inferior também é fixed z-40 e cobria o compositor;
        // desviar dela é mais estável que disputar camada. Já inclui a área segura.
        "fixed right-2 bottom-[calc(var(--rodape-ocupado,0px)+0.5rem)] z-40 flex flex-col overflow-hidden rounded-xl border border-border bg-background shadow-2xl",
        "w-[calc(100vw-1rem)] sm:right-4 sm:bottom-[calc(var(--rodape-ocupado,0px)+1rem)] sm:w-[400px]",
        minimizada ? "h-auto" : "h-[min(640px,calc(100dvh-5rem-var(--rodape-ocupado,0px)))]",
      )}
    >
      <header className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2">
        {/* Minimizada, a faixa inteira é o alvo de "restaurar" — é o que sobra
            na tela, e um alvo de 32px no canto seria caça. Aberta, é só texto. */}
        {minimizada ? (
          <button type="button" onClick={onAlternarMinimizada} className="min-w-0 flex-1 text-left">
            {identificacao}
          </button>
        ) : (
          <div className="min-w-0 flex-1">{identificacao}</div>
        )}
        <Button asChild variant="ghost" size="sm" className="size-11 shrink-0 px-0 lg:size-8">
          <Link
            href={hrefDoInbox}
            aria-label={t("Abrir conversa completa no Inbox")}
            title={t("Abrir conversa completa no Inbox")}
            data-testid="chat-flutuante-abrir-inbox"
          >
            <ArrowSquareOut size={16} aria-hidden />
          </Link>
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="size-11 shrink-0 px-0 lg:size-8"
          onClick={onAlternarMinimizada}
          aria-label={minimizada ? t("Restaurar conversa") : t("Minimizar conversa")}
          title={minimizada ? t("Restaurar conversa") : t("Minimizar conversa")}
          aria-expanded={!minimizada}
          data-testid="chat-flutuante-minimizar"
        >
          {minimizada ? <CaretUp size={16} aria-hidden /> : <Minus size={16} aria-hidden />}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="size-11 shrink-0 px-0 lg:size-8"
          onClick={() => {
            // A conversa pode ter mudado o card (prévia, "sem ler"). Reler o
            // quadro atualiza os dados SEM tocar em rolagem, filtro ou funil —
            // é cache, não rota. Mora aqui, e não no provider, porque o
            // provider envolve a página inteira e não deve exigir nada para
            // montar quando nenhuma conversa está aberta.
            void qc.invalidateQueries({ queryKey: ["board", pipelineId] });
            onFechar();
          }}
          aria-label={t("Fechar janela da conversa")}
          title={t("Fechar janela da conversa")}
          data-testid="chat-flutuante-fechar"
        >
          <X size={16} aria-hidden />
        </Button>
      </header>

      {/* `hidden` e não desmontar: minimizar não pode jogar fora o rascunho. */}
      <div className={cn("flex min-h-0 flex-1 flex-col", minimizada && "hidden")}>
        {conversa ? (
          <>
            <div className="relative min-h-0 flex-1 overflow-hidden">
              <ChatThread
                conversationId={conversa.id}
                provider={provider}
                onResponder={setRespondendo}
                dono={{
                  userId: conversa.assigned_to_user_id ?? null,
                  nome: conversa.assigned_to_user_name ?? null,
                }}
                contatoId={contato?.id ?? null}
                contatoRecusaEnvio={Boolean(contato?.is_blocked || contato?.is_personal)}
                // A janela é fixa sobre uma página que rola: acompanhar o fim do
                // fio não pode arrastar o quadro por baixo.
                soNaCaixa
              />
            </div>
            {/* Com "assumir antes de responder" ligado (#3012), o compositor
                trava e manda assumir — e o "Assumir" do Inbox mora no cabeçalho
                dele, que esta janela não monta. Sem este botão a pessoa leria
                a ordem sem ter onde cumpri-la. Mesmo gancho, mesma rota. */}
            {travas.aguardandoAssumir && (
              <div className="flex shrink-0 justify-end border-t border-border px-3 py-1.5">
                <Button
                  type="button"
                  size="sm"
                  disabled={assumir.isPending}
                  onClick={() =>
                    assumir.mutate({
                      conversation_id: conversa.id,
                      expected_assignee: conversa.assigned_to_user_id ?? null,
                    })
                  }
                  data-testid="chat-flutuante-assumir"
                >
                  {t("Assumir")}
                </Button>
              </div>
            )}
            {travas.janelaFechada && (
              <JanelaFechadaAviso
                conversationId={conversa.id}
                provider={provider}
                motivo={travas.janelaFechada}
              />
            )}
          </>
        ) : (
          <div
            className="flex min-h-0 flex-1 items-center justify-center px-6 text-center text-sm text-muted-foreground"
            role="status"
          >
            {naoAchou ? (
              t("Conversa não encontrada ou fora do seu acesso.")
            ) : falhou ? (
              <span className="flex flex-col items-center gap-2">
                {t("Não foi possível carregar a conversa.")}
                <Button variant="outline" size="sm" onClick={() => void consulta.refetch()}>
                  {t("Tentar novamente")}
                </Button>
              </span>
            ) : (
              t("Carregando…")
            )}
          </div>
        )}
        {conversa && (
          <div className="shrink-0">
            <Composer
              ref={composerRef}
              conversationId={conversa.id}
              rascunhoGuardado={rascunhoGuardado}
              mencaoNoGrupo={travas.mencaoNoGrupo}
              agendamentoLigado={travas.agendamentoLigado}
              blockedReason={travas.blockedReason}
              janelaFechada={travas.janelaFechada}
              disabled={travas.disabled}
              aguardandoAssumir={travas.aguardandoAssumir}
              recusaNotaDeVoz={travas.recusaNotaDeVoz}
              contactName={contato?.name ?? null}
              contactDisplayName={contato?.display_name}
              currentContactId={conversa.contact_id}
              respondendo={respondendo}
              onCancelarResposta={() => setRespondendo(null)}
              usuarioId={user.id}
            />
          </div>
        )}
      </div>
    </section>
  );
}
