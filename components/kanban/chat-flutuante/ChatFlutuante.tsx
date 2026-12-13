"use client";
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";

import type { ComposerHandle, RascunhoDoComposer } from "@/components/inbox/Composer";
import { ContextoDoChatFlutuante, type ChatFlutuanteApi } from "./contexto";
import { JanelaDaConversa } from "./JanelaDaConversa";

/**
 * O CHAT FLUTUANTE DO FUNIL — responder ao lead sem sair do quadro.
 *
 * ─── A dor ──────────────────────────────────────────────────────────────────
 *
 * O atalho do card levava ao Inbox (`/app/inbox?id=…`). Responder era rápido; o
 * caro era VOLTAR: o funil recarregava do topo, a rolagem horizontal se perdia,
 * e o vendedor que estava passando etapa por etapa precisava achar de novo o
 * card em que parou. Em quem atende o funil o dia inteiro, isso é a rotina.
 *
 * ─── Por que agora o composer cabe aqui (e antes não cabia) ─────────────────
 *
 * O `ConversaSlot` explicava por que NÃO havia composer no quadro: duas cópias
 * do mesmo campo divergem. Continua verdade, e por isso a janela não copia
 * nada: ela monta o MESMO `ChatThread` e o MESMO `Composer` do Inbox — anexos,
 * áudio, respostas rápidas com "/", nota interna, agendamento — e decide as
 * travas pela MESMA função (`lib/inbox/travas-do-composer.ts`) que o Inbox
 * passou a chamar. O conserto que entra num entra nos dois.
 *
 * ─── O quadro não sai do lugar ──────────────────────────────────────────────
 *
 * A janela é um elemento fixo POR CIMA do quadro, não uma rota: abrir e fechar
 * não navegam, então rolagem, filtros da URL, funil e seleção ficam exatamente
 * onde estavam. A conversa completa continua a um clique (o botão do cabeçalho
 * da janela, e Ctrl/⌘+clique na prévia do card abre o Inbox em outra aba).
 *
 * ─── Fora do funil, nada muda ───────────────────────────────────────────────
 *
 * Quem não está dentro do provider (a ficha do contato, por exemplo) recebe
 * `null` de `useChatFlutuante()` e segue com o elo para o Inbox de sempre. A
 * janela é uma capacidade da TELA do funil, não do componente do card.
 *
 * Uma janela por vez: abrir outra conversa troca a da janela — o rascunho da
 * anterior fica guardado (como no Inbox, o texto é DA conversa) e volta se ela
 * for reaberta.
 */

export function ChatFlutuanteProvider({
  children,
  pipelineId,
}: {
  children: ReactNode;
  /** O quadro a reler ao fechar: a prévia e o "sem ler" do card mudam com a conversa. */
  pipelineId: string;
}) {
  const qc = useQueryClient();
  const [aberta, setAberta] = useState<{
    id: string;
    versao: number;
    /** O rascunho devolvido ao campo nesta abertura — daí em diante o dono é o editor. */
    rascunho: RascunhoDoComposer | null;
  } | null>(null);
  const [minimizada, setMinimizada] = useState(false);
  const composerRef = useRef<ComposerHandle | null>(null);
  const rascunhos = useRef(new Map<string, RascunhoDoComposer>());
  // Espelho para os gestos (abrir/fechar) lerem a conversa atual sem depender
  // de um render que ainda não aconteceu.
  const abertaRef = useRef(aberta);
  useLayoutEffect(() => {
    abertaRef.current = aberta;
  }, [aberta]);

  /** Guarda o que está no campo ANTES de a janela trocar ou sumir. */
  const guardarRascunhoAtual = useCallback(() => {
    const atual = abertaRef.current;
    const rascunho = composerRef.current?.guardarRascunho?.();
    if (!atual || !rascunho) return;
    const temAlgo =
      rascunho.texto ||
      rascunho.arquivos.length ||
      rascunho.modo === "note" ||
      rascunho.sugestaoUsada;
    if (temAlgo) rascunhos.current.set(atual.id, rascunho);
    else rascunhos.current.delete(atual.id);
  }, []);

  const abrir = useCallback(
    (conversationId: string) => {
      setMinimizada(false);
      if (abertaRef.current?.id === conversationId) return;
      guardarRascunhoAtual();
      const rascunho = rascunhos.current.get(conversationId) ?? null;
      rascunhos.current.delete(conversationId);
      setAberta((anterior) => ({
        id: conversationId,
        versao: (anterior?.versao ?? 0) + 1,
        rascunho,
      }));
    },
    [guardarRascunhoAtual],
  );

  const fechar = useCallback(() => {
    guardarRascunhoAtual();
    setAberta(null);
    setMinimizada(false);
    // A conversa pode ter mudado o card (prévia, "sem ler"). Reler o quadro
    // atualiza os dados SEM tocar em rolagem, filtro ou funil — é cache, não rota.
    void qc.invalidateQueries({ queryKey: ["board", pipelineId] });
  }, [guardarRascunhoAtual, qc, pipelineId]);

  const api = useMemo<ChatFlutuanteApi>(
    () => ({ abrir, fechar, conversaAberta: aberta?.id ?? null }),
    [abrir, fechar, aberta?.id],
  );

  return (
    <ContextoDoChatFlutuante.Provider value={api}>
      {children}
      {aberta && (
        <JanelaDaConversa
          key={`${aberta.id}:${aberta.versao}`}
          conversationId={aberta.id}
          composerRef={composerRef}
          rascunhoGuardado={aberta.rascunho}
          minimizada={minimizada}
          onAlternarMinimizada={() => setMinimizada((m) => !m)}
          onFechar={fechar}
        />
      )}
    </ContextoDoChatFlutuante.Provider>
  );
}
