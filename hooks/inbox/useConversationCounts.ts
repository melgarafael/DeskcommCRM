"use client";
import { useSyncExternalStore } from "react";

import { useQuery } from "@tanstack/react-query";

import { apiClient } from "@/lib/api/client";
import { assinarCanalDaLista, lerCanalDaListaMontado } from "@/hooks/inbox/recargaDasConversas";
import {
  type ModoDeEtiqueta,
  marcadoresEscolhidos,
} from "@/lib/inbox/marcador-da-conversa";

export interface ConversationCounts {
  /**
   * OPCIONAIS de propósito: um cache de react-query gravado antes deste deploy
   * não tem estes campos, e a tela lê o cache antes da primeira resposta nova.
   * Marcá-los obrigatórios daria `undefined` onde o tipo promete `number` — e o
   * badge imprimiria "NaN" no primeiro segundo depois de atualizar.
   */
  fila?: number;
  automatico?: number;
  /** Nome antigo de `fila`, mantido pela rota versionada. Prefira `fila`. */
  unassigned: number;
  mine: number;
  all: number;
  /** Opcional pelo mesmo motivo dos de cima: cache gravado antes deste deploy não tem. */
  closed?: number;
  /** A aba "Arquivadas" (#923). Opcional pelo mesmo motivo: cache antigo não tem. */
  archived?: number;
  /**
   * As abas cujo número PAROU no teto de cem linhas (#4451). Opcional pelo
   * mesmo motivo dos de cima: um cache gravado antes deste deploy não tem o
   * campo, e a tela não pode tratar "cache antigo" como "tudo truncado" — sem o
   * campo ela simplesmente não marca nada até a primeira resposta nova.
   *
   * Ausente = nenhuma aba bateu no teto, e todo número é exato (inclusive zero).
   */
  truncadas?: readonly ("closed" | "archived")[];
  /**
   * A aba "Pessoal" (#4434): o pessoal DESTE usuário, em qualquer status. Opcional
   * pelo mesmo motivo dos de cima — cache gravado antes deste deploy não tem o
   * campo, e `undefined` some do badge em vez de virar zero.
   */
  pessoal?: number;
  /**
   * Quantas conversas ESPERAM gente em cada fila (#3876), por id de setor. É o
   * número que o seletor mostra ao lado do nome de cada fila. Opcional pela
   * mesma razão dos de cima, e vazio quando a organização não usa setores.
   */
  por_fila?: Record<string, number>;
}

/** Os filtros auxiliares ligados na barra, que a contagem tem de aplicar junto. */
export interface FiltrosDaContagem {
  unread?: boolean;
  /**
   * A etiqueta, ou VÁRIAS (#1274).
   *
   * O badge conta o MESMO que a lista mostra, então ele recebe a MESMA lista. E
   * `append`, nunca `set`: com `set` a segunda etiqueta substituiria a primeira e
   * o badge contaria um filtro diferente do que a lista aplicou — a divergência
   * que o módulo inteiro existe para impedir.
   */
  tag?: string | readonly string[];
  /** E ou OU entre as etiquetas escolhidas (#1274). `e` é o padrão. */
  tagMode?: ModoDeEtiqueta;
  channel_session_id?: string;
  /** O atendente escolhido pelo gerente — as contagens olham só as dele. */
  assigned_to?: string;
  /**
   * A fila escolhida (#3876). Entra na chave da query como os outros: o badge
   * tem de contar a fila que a lista mostra, não o total da aba.
   */
  sector_id?: string;
}

/**
 * De quanto em quanto tempo o badge se refaz com a aba do navegador VISÍVEL —
 * a REDE DE SEGURANÇA, não mais o motor da atualização.
 *
 * ─── A terceira fatia do #4325 ─────────────────────────────────────────────
 * As duas primeiras tiraram o `count: 'exact'` das pastas de histórico (#4451)
 * e desarmaram o relógio com a aba oculta. O que restava era o motor: a cada
 * 30 s, em toda tela do Inbox (o badge vive no shell), a rota refaz SEIS
 * contagens sobre a organização inteira — com o operador parado ou não.
 *
 * A pergunta certa não é "de quanto em quanto tempo", é "quando o número
 * muda": nunca no relógio, sempre num evento de `conversations` — mensagem
 * nova, dono, fila, status. O canal realtime da lista já recebe exatamente
 * esses eventos, e `recargaDasConversas` passou a invalidar a família
 * `conversation-counts` junto com a lista, agrupado numa janela própria.
 *
 * Este intervalo continua armado, agora a 5 minutos, por um único motivo: o
 * Realtime pode cair sem a pessoa saber. Ele é o piso de defasagem do número
 * com o canal MORTO; com o canal vivo, quem atualiza é o evento. 30 s → 5 min
 * corta em dez vezes o polling exato e não muda o que o operador vê numa tela
 * viva.
 *
 * ─── Só vale ONDE o canal está montado (CR do mantenedor no #5403) ─────────
 * O mesmo número aparece fora do Inbox: `components/shell/ContadorDaFila.tsx`
 * usa este hook no menu lateral e na barra inferior, em TODA tela, e o canal
 * só existe dentro de `InboxLayout`. No Kanban e na Agenda não há evento para
 * acelerar o número, e o aviso "conversas esperando uma pessoa" — pedido
 * justamente para quem está fora do Inbox ver a passagem da IA — não pode
 * demorar mais que os 30 s de hoje. Por isso a cadência é escolhida pela
 * montagem do canal (`lerCanalDaListaMontado`): com canal, 5 min; sem canal,
 * os `INTERVALO_SEM_CANAL_MS` de sempre.
 */
export const INTERVALO_DE_SEGURANCA_MS = 300_000;

/**
 * A cadência de hoje, preservada para quem NÃO tem o canal da lista montado —
 * ou seja, o badge do shell em qualquer tela fora do Inbox (#5403). Quem
 * garante que ela não se aplica dentro do Inbox é `useConversationsRealtime`,
 * que registra a montagem do canal em `recargaDasConversas`.
 */
export const INTERVALO_SEM_CANAL_MS = 30_000;

/**
 * "A aba do navegador está à vista?" — como ESTADO, não como leitura solta.
 *
 * ─── Por que virou estado ──────────────────────────────────────────────────
 *
 * O React Query já não BUSCA com o documento oculto (`refetchIntervalInBackground`
 * é `false` por padrão), mas isso é default de biblioteca: o intervalo seguia
 * ARMADO, disparando a cada 30 s para, dentro do callback, descobrir que não
 * devia buscar. A garantia também desapareceria no dia em que qualquer
 * `defaultOptions` global ligasse o refetch em segundo plano.
 *
 * Aqui a ocultação DESARMA o intervalo (`false`), porque ela re-renderiza o hook
 * e o React Query recalcula os timers. Ao voltar, o intervalo é rearmado e a
 * próxima contagem sai 30 s depois: `refetchOnWindowFocus` é `false` no cliente
 * global (`lib/query/client.ts`), então a volta não refaz na hora.
 */
function assinarVisibilidade(aoMudar: () => void): () => void {
  if (typeof document === "undefined") return () => {};
  document.addEventListener("visibilitychange", aoMudar);
  return () => document.removeEventListener("visibilitychange", aoMudar);
}

function lerVisibilidade(): boolean {
  return typeof document === "undefined" || document.visibilityState === "visible";
}

function useDocumentoVisivel(): boolean {
  // #4325: inicializador de `useState` que lê o navegador roda DE NOVO na
  // hidratação, com `window` de verdade, e o cliente diverge do HTML que o
  // servidor mandou (cerca `hidratacao-useState-nao-le-o-navegador`). Com
  // `useSyncExternalStore` o snapshot do servidor é determinístico e o do
  // cliente só é lido depois da montagem.
  return useSyncExternalStore(assinarVisibilidade, lerVisibilidade, () => true);
}

/**
 * Contagens por visão do inbox (G4-02). O endpoint usa o client RLS-scoped —
 * um agent em modo own* recebe a contagem do seu escopo, não o total da org.
 */
export function useConversationCounts(
  orgId: string | null,
  filtros: FiltrosDaContagem = {},
) {
  const documentoVisivel = useDocumentoVisivel();
  /**
   * COM o canal da lista na árvore, o motor do número é o evento e o relógio
   * pode ser a rede de 5 min. SEM ele (badge do shell no Kanban, na Agenda, em
   * qualquer tela fora do Inbox), não há evento que chegue até aqui: a cadência
   * volta a ser a de hoje, 30 s (#5403).
   *
   * `useSyncExternalStore` pela mesma razão da visibilidade: o snapshot do
   * servidor é determinístico (`false`) e o do cliente só é lido depois da
   * montagem — inicializador de estado que lê o navegador divergiria do HTML.
   */
  const canalDaListaMontado = useSyncExternalStore(
    assinarCanalDaLista,
    lerCanalDaListaMontado,
    () => false,
  );
  const intervalo = canalDaListaMontado ? INTERVALO_DE_SEGURANCA_MS : INTERVALO_SEM_CANAL_MS;
  const qs = new URLSearchParams();
  if (filtros.unread) qs.set("unread", "true");
  for (const marcador of marcadoresEscolhidos(
    typeof filtros.tag === "string" ? [filtros.tag] : (filtros.tag ?? []),
  ))
    qs.append("tag", marcador);
  // Só `ou` viaja: `e` é o padrão, e mandar `&modo=e` num link de hoje mudaria a
  // URL sem mudar o sentido do filtro.
  if (filtros.tagMode === "ou") qs.set("modo", "ou");
  if (filtros.channel_session_id) qs.set("channel_session_id", filtros.channel_session_id);
  if (filtros.assigned_to) qs.set("assigned_to", filtros.assigned_to);
  if (filtros.sector_id) qs.set("sector_id", filtros.sector_id);
  const sufixo = qs.toString();

  return useQuery({
    // ⚠️ OS FILTROS ENTRAM NA CHAVE. Sem isso o react-query devolveria a contagem
    // guardada para OUTRO conjunto de filtros, sem ir ao servidor — e o badge
    // voltaria a mentir, agora pelo cache. Seria o mesmo defeito por outra porta.
    queryKey: ["conversation-counts", orgId, sufixo],
    enabled: !!orgId,
    // #4325 (terceira fatia): o relógio deixou de ser o motor do badge. O evento
    // de `conversations` que a lista já recebe invalida esta família por
    // prefixo (`recargaDasConversas`); aqui só fica a rede de segurança — 5 min
    // com o canal montado, 30 s sem ele (#5403). Com o documento oculto o
    // intervalo é `false` (desarmado) — segunda fatia, preservada.
    refetchIntervalInBackground: false,
    refetchInterval: documentoVisivel ? intervalo : false,
    queryFn: () =>
      apiClient
        .get<{ data: ConversationCounts }>(
          `/api/v1/conversations/counts${sufixo ? `?${sufixo}` : ""}`,
        )
        .then((r) => r.data),
  });
}
