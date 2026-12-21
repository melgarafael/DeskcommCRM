"use client";
import type { InfiniteData } from "@tanstack/react-query";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { apiClient } from "@/lib/api/client";
import type { ConversationWithContact } from "./useConversationsRealtime";

interface ResumeArgs {
  conversation_id: string;
}

/** O que a pessoa fez, devolvido junto com o controle — nunca só o controle. */
export interface ContinuidadeDaRetomada {
  houve_atendimento_humano: boolean;
  resumo: string;
  decisoes: number;
  notas: number;
}

interface ResumeResponse {
  data: { reactivated: boolean; continuidade: ContinuidadeDaRetomada };
}

/** Uma página da lista como o `useInfiniteQuery` guarda (o bastante para trocar a linha). */
interface PaginaDaLista {
  data: ConversationWithContact[];
}

type ListaEmCache = InfiniteData<PaginaDaLista>;

/**
 * Os status em que a devolução reabre o episódio — espelho da lista de
 * `lib/escalacao/retomada.ts` (passo 2 da devolução). Encerrada não é
 * reaberta: o banco mantém o status e a tela só precisa não mentir sobre quem
 * manda.
 */
const STATUS_REATIVAVEIS = new Set(["open", "pending", "claimed", "ai_handling"]);

/**
 * A CONVERSA COMO A DEVOLUÇÃO CONFIRMADA JÁ A DEIXOU.
 *
 * ─── Por que o cache precisa disto, e não só da invalidação ──────────────────
 * A rota devolve `{ reactivated: true }` e o banco já está devolvido, mas o
 * `onSuccess` antigo só invalidava três chaves. Numa busca que ainda estava em
 * voo e não tinha dado, o `invalidateQueries` do React Query NÃO cancela a
 * requisição: `query.fetch` só chama `cancel()` quando já existe `data` — sem
 * ele, o refetch se pendura na busca antiga (lida antes do commit) e a resposta
 * velha é o que entra no cache. O botão "Devolver ao automático" continuava no
 * cabeçalho até um realtime/foco/polling posterior: medido em ~20 s na #6525,
 * com o POST em 200 e a conversa já em `ai_handling`.
 *
 * Aqui a linha confirmada é aplicada com os MESMOS campos que o servidor grava
 * nos passos (0b) e (2) de `devolverAtendimentoAoAgente`: `force_human` do
 * contato liberado, silêncio e handoff zerados, dono solto (`assigned_at`
 * também), `assignee_kind='ai'` e status reaberto quando era reativável. Assim
 * `comandoDaConversa` volta a dizer "automático" e `travaVigente` (a pergunta
 * que acende o botão) é falsa na hora — sem esperar polling nem reload.
 *
 * O que não é derivável daqui (metadata da retomada, setor, elegibilidade do
 * contato) continua vindo da reconciliação: as três invalidações seguem logo
 * abaixo, agora contra uma busca nova em vez de uma resposta velha.
 */
export function devolvidaAoAutomatico(conversa: ConversationWithContact): ConversationWithContact {
  const status = STATUS_REATIVAVEIS.has(conversa.status) ? "ai_handling" : conversa.status;
  return {
    ...conversa,
    status,
    ...(status !== conversa.status ? { status_changed_at: new Date().toISOString() } : {}),
    assigned_to_user_id: null,
    assigned_to_user_name: null,
    assigned_at: null,
    assignee_kind: "ai",
    bot_silenced_until: null,
    last_handoff_at: null,
    last_handoff_reason: null,
    ...(conversa.contacts
      ? { contacts: { ...conversa.contacts, force_human: false } }
      : {}),
  };
}

/**
 * Devolve a conversa ao atendimento automático.
 *
 * A rota existia desde a IA-06 e NENHUMA tela a chamava — passagem para humano
 * sem caminho de volta na interface. Enquanto isso, ela também não devolvia de
 * verdade (ver `lib/escalacao/retomada.ts`). O botão e o conserto andam juntos
 * de propósito: um botão sobre a rota antiga seria uma porta para uma sala vazia.
 */
export function useResumeAiAttendance() {
  const qc = useQueryClient();

  return useMutation({
    mutationFn: async (args: ResumeArgs) =>
      apiClient.post<ResumeResponse>(
        `/api/v1/conversations/${args.conversation_id}/reactivate-bot`,
        {},
      ),
    onError: (err) => showApiError(err),
    onSuccess: async (resposta, args) => {
      const id = args.conversation_id;
      if (resposta?.data?.reactivated === true) {
        // Cancela ANTES de atualizar e antes de invalidar: a resposta de uma
        // busca em voo foi lida antes desta escrita confirmada e não pode
        // sobrescrever a devolução. `invalidateQueries` sozinho não basta —
        // sem dado em cache ele reaproveita a busca em curso (ver acima).
        await Promise.all([
          qc.cancelQueries({ queryKey: ["conversation", id] }),
          qc.cancelQueries({ queryKey: ["conversations"] }),
        ]);

        qc.setQueryData<ConversationWithContact>(["conversation", id], (aberta) =>
          aberta ? devolvidaAoAutomatico(aberta) : aberta,
        );

        // A linha da lista também: o cabeçalho normalmente lê `inList`, e sem
        // esta mescla ele só saberia da volta quando a recarga da lista
        // terminasse — que é justamente o atraso que a issue mede.
        qc.setQueriesData<ListaEmCache>({ queryKey: ["conversations"] }, (listas) =>
          listas
            ? {
                ...listas,
                pages: listas.pages.map((pagina) => ({
                  ...pagina,
                  data: pagina.data.map((c) => (c.id === id ? devolvidaAoAutomatico(c) : c)),
                })),
              }
            : listas,
        );
      }
      qc.invalidateQueries({ queryKey: ["conversations"] });
      qc.invalidateQueries({ queryKey: ["conversation", id] });
      // Irmão do par: `usePauseAiAttendance` já invalidava a contagem, e devolver
      // a conversa ao automático muda o mesmo número — só que para o outro lado.
      // Sem esta linha, retomar a IA deixava o badge do bucket velho até um
      // F5, o mesmo defeito do #998 por outra porta.
      qc.invalidateQueries({ queryKey: ["conversation-counts"] });
    },
  });
}
