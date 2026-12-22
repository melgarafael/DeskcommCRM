"use client";
import { useMutation, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { useRef } from "react";
import { apiClient } from "@/lib/api/client";
import { participanteDoJid } from "@/lib/grupos/mencao-no-envio";
import { CHAVE_DAS_MENCOES } from "@/lib/messaging/mencoes-de-grupo";
import { CHAVE_DO_RITMO_DE_CONVERSAS_NOVAS } from "@/hooks/inbox/useRitmoDeConversasNovas";
import { randomId } from "@/lib/random-id";
import { showApiError } from "@/components/feedback/ApiErrorToast";
import type { Message } from "@/lib/types/messaging";
import { TETO_DE_MIDIA_MS } from "@/lib/waha/teto-de-midia";

interface SendArgs {
  conversation_id: string;
  body?: string;
  media_url?: string;
  media_mime?: string;
  media_storage_path?: string;
  /**
   * O nome ORIGINAL do anexo (#4457). Sem ele o servidor só conhece o basename
   * aleatório do bucket, e é esse nome que o cliente veria no WhatsApp.
   */
  media_filename?: string;
  media_size_bytes?: number;
  type?: string;
  /** #6439: arquivo vindo do menu "Documento" — sai como documento, sem olhar o MIME. */
  como_documento?: boolean;
  /**
   * Definição aprovada — o caminho de volta quando a janela de 24h fechou. A
   * rota já aceitava estes campos; só o front nunca os mandava, então não havia
   * como disparar um modelo pelo inbox.
   */
  template_name?: string;
  template_language?: string;
  template_values?: Record<string, string>;
  /** A mensagem citada — id da NOSSA linha; o handler traduz para o do canal. */
  reply_to_message_id?: string;
  /** Quem a mensagem menciona num grupo (#5879): o JID de cada participante. */
  mentions?: string[];
  /** #6541: envia esta mensagem sem o prefixo da assinatura do atendente. */
  sem_assinatura?: boolean;
  metadata?: Record<string, unknown>;
}

interface MessagesPage {
  data: Message[];
  meta?: { cursor?: string | null; has_more?: boolean };
}

/** O mesmo envio (mesma conversa, mesmo conteúdo) tem a mesma identidade. */
const identidadeDoEnvio = (input: SendArgs) => JSON.stringify(input);

/**
 * Por quanto tempo o mesmo texto depois de um erro ainda é "tentar de novo".
 * Mais tarde que isto, "ok" ou "Bom dia!" é uma mensagem nova — e o recibo do
 * servidor vale 24h, então reaproveitar a chave calaria a mensagem nova.
 */
const REAPROVEITA_CHAVE_MS = 2 * 60 * 1000;

/**
 * Quanto o navegador espera um envio COM MÍDIA — acima do teto do servidor.
 *
 * O servidor espera o WAHA até `TETO_DE_MIDIA_MS` (vídeo de dezenas de MB, com
 * `convert`). Com o prazo padrão de escrita do `apiClient` (30s), a tela
 * desistia antes: um vídeo de ~40 MB saía, a bolha mostrava ✓, e o diálogo
 * "Enviar anexo" voltava com "Enviar" ativo. Clicar de novo subia o arquivo
 * outra vez (caminho novo no Storage, logo chave de idempotência nova) e o
 * cliente recebia o vídeo DUAS vezes — medido na prova de tela do #4422.
 *
 * Esperando mais que o servidor, a resposta (enviada ou falhou) sempre chega,
 * e o diálogo fica em "enviando" até lá. Os 30s de folga cobrem o que a rota faz
 * antes do envio ao WAHA (resolver o chat, até `TETO_PADRAO_MS`, e o banco).
 */
export const PRAZO_DO_ENVIO_DE_MIDIA_MS = TETO_DE_MIDIA_MS + 30_000;

export function useSendMessage() {
  const qc = useQueryClient();
  /**
   * A chave de idempotência de cada envio que FALHOU há pouco.
   *
   * Depois de um erro de rede o texto volta ao campo; se a pessoa toca Enviar
   * de novo com o mesmo texto, a chave é a mesma e o servidor devolve o recibo
   * do primeiro envio em vez de mandar duas vezes (o primeiro pode ter saído).
   * Texto editado é outra mensagem e ganha outra chave. Só em memória: nada do
   * atendimento fica guardado no aparelho.
   */
  const chaves = useRef(new Map<string, { chave: string; falhouEm: number }>());

  const envio = useMutation({
    mutationFn: async (input: SendArgs) => {
      const identidade = identidadeDoEnvio(input);
      const anterior = chaves.current.get(identidade);
      // Só a chave de um envio que FALHOU há pouco. A de um envio ainda em voo
      // não: o campo foi limpo no envio, então o mesmo texto de novo é a pessoa
      // escrevendo outra vez, e não o mesmo toque repetido.
      const idempotencyKey = anterior && Date.now() - anterior.falhouEm < REAPROVEITA_CHAVE_MS
        ? anterior.chave
        : randomId();
      chaves.current.delete(identidade);
      try {
        const comMidia = Boolean(input.media_storage_path || input.media_url);
        return await apiClient.post<{ data: Message }>("/api/v1/messages", input, {
          idempotencyKey,
          ...(comMidia ? { timeoutMs: PRAZO_DO_ENVIO_DE_MIDIA_MS } : {}),
        });
      } catch (err) {
        chaves.current.set(identidade, { chave: idempotencyKey, falhouEm: Date.now() });
        throw err;
      }
    },
    onMutate: async (args) => {
      if (args.media_storage_path || args.media_url || args.type === "contact") return {};

      const queryKey = ["messages", args.conversation_id];
      await qc.cancelQueries({ queryKey });

      const tempId = `temp-${randomId()}`;
      const tempMsg: Message = {
        id: tempId,
        organization_id: "",
        conversation_id: args.conversation_id,
        channel_session_id: "",
        contact_id: "",
        external_id: null,
        type: args.type ?? "text",
        direction: "outbound",
        status: "queued",
        ack: null,
        error_code: null,
        error_message: null,
        body: args.body ?? null,
        media_url: args.media_url ?? null,
        media_mime: args.media_mime ?? null,
        media_size_bytes: null,
        media_storage_path: null,
        reply_to_message_id: args.reply_to_message_id ?? null,
        sent_via: "user",
        sent_by_user_id: null,
        sent_at: new Date().toISOString(),
        delivered_at: null,
        read_at: null,
        metadata: {
          _optimistic: true,
          // #5879: a bolha provisória já troca `@<dígitos>` pela palavra do
          // dicionário, em vez de piscar o número cru até o servidor responder
          // com os nomes.
          ...(args.mentions?.length
            ? { [CHAVE_DAS_MENCOES]: args.mentions.map(participanteDoJid).filter((m) => m !== null) }
            : {}),
        },
        // Mensagem que acaba de sair não foi editada nem apagada — mas os
        // campos precisam existir: sem eles o otimista não é do mesmo tipo do
        // que volta do servidor, e a bolha passaria a renderizar dois formatos.
        edited_at: null,
        revoked_at: null,
        created_at: new Date().toISOString(),
        // Sem isto a regra de reenvio não sabe que a linha acabou de nascer.
        updated_at: new Date().toISOString(),
      };

      qc.setQueryData<InfiniteData<MessagesPage>>(queryKey, (old) => {
        if (!old) return old;
        const pages = [...old.pages];
        if (pages.length > 0) {
          // A primeira página contém as mensagens mais recentes. As páginas
          // seguintes são carregadas para trás no histórico.
          const newest = pages[0]!;
          pages[0] = {
            ...newest,
            data: [...newest.data, tempMsg],
          };
        }
        return { ...old, pages };
      });

      return { tempId };
    },
    onSuccess: (result, args, context) => {
      const real = result.data;
      const queryKey = ["messages", args.conversation_id];
      qc.setQueryData<InfiniteData<MessagesPage>>(queryKey, (old) => {
        if (!old || old.pages.length === 0) return old;
        // O Realtime pode ter buscado a mensagem real antes da resposta do
        // POST. Remover ambas as cópias antes de inseri-la evita duplicação.
        const pages = old.pages.map((page) => ({
          ...page,
          data: page.data.filter((m) => m.id !== context?.tempId && m.id !== real.id),
        }));
        pages[0] = { ...pages[0]!, data: [...pages[0]!.data, real] };
        return { ...old, pages };
      });
    },
    onError: (err, args, context) => {
      if (context?.tempId) {
        qc.setQueryData<InfiniteData<MessagesPage>>(["messages", args.conversation_id], (old) =>
          old
            ? {
                ...old,
                pages: old.pages.map((page) => ({
                  ...page,
                  data: page.data.filter((m) => m.id !== context.tempId),
                })),
              }
            : old,
        );
      }
      showApiError(err);
    },
    onSettled: (_data, _err, args) => {
      qc.invalidateQueries({ queryKey: ["messages", args.conversation_id] });
      qc.invalidateQueries({ queryKey: ["conversations"] });
      // #5893: um envio pode ter aberto conversa nova. Recontar na hora é o que
      // faz a faixa aparecer no mesmo dia (e no mesmo minuto) em que o número
      // passa do recomendado, em vez de só no próximo carregamento do inbox.
      qc.invalidateQueries({
        queryKey: [CHAVE_DO_RITMO_DE_CONVERSAS_NOVAS, args.conversation_id],
      });
    },
  });
  /**
   * #6262 — os callbacks passados ao `mutate` pertencem ao OBSERVER, e o
   * TanStack Query v5 só executa os da ÚLTIMA chamada quando dois envios se
   * sobrepõem. Aqui cada chamada tem o seu `mutateAsync` e dispara os próprios
   * `onSuccess`/`onError`/`onSettled`: o que falhou continua restaurável mesmo
   * depois de outro envio ter saído. Os callbacks do hook (`onSuccess`,
   * `onError`) continuam no `useMutation` e rodam para toda mutação.
   */
  return {
    ...envio,
    mutate: (
      entrada: SendArgs,
      opcoes?: Parameters<typeof envio.mutate>[1],
    ) => {
      const contexto = { client: qc, meta: undefined };
      void envio.mutateAsync(entrada).then(
        (dados) => {
          opcoes?.onSuccess?.(dados, entrada, undefined, contexto);
          opcoes?.onSettled?.(dados, null, entrada, undefined, contexto);
        },
        (erro) => {
          opcoes?.onError?.(erro, entrada, undefined, contexto);
          opcoes?.onSettled?.(undefined, erro, entrada, undefined, contexto);
        },
      );
    },
  };
}
