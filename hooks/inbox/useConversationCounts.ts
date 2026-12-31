"use client";
import { useSyncExternalStore } from "react";

import { useQuery, type UseQueryResult } from "@tanstack/react-query";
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

/**
 * O recorte que o crachá da Fila lê (#4326, item 2).
 *
 * O modo `?somente=fila` devolve SÓ estes dois campos — `unassigned` é o nome
 * antigo de `fila`, mantido pela rota versionada. Um tipo separado evita a
 * mentira de prometer `mine`/`all` a quem pediu o modo leve: aqui o que não vem
 * não existe no tipo.
 */
export type ContagemDaFila = Pick<ConversationCounts, "fila" | "unassigned">;

/** Como a contagem é pedida. Ausente = a resposta completa, das abas todas. */
export interface OpcoesDaContagem {
  /**
   * #4326, item 2: pede SÓ a Fila (`?somente=fila`).
   *
   * O contador da Fila desenha um número e, sem isto, pagava as outras cinco
   * contagens, as duas pastas de histórico e o mapa por setor na mesma
   * requisição — 12 consultas por 30 s, em toda tela. O modo leve roda 4.
   */
  somenteFila?: boolean;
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
 * A cadência de quem NÃO tem o canal da lista montado — o badge do shell em
 * qualquer tela fora do Inbox (Kanban, Agenda, barra inferior).
 *
 * 30 s é a cadência que a tela já tinha. O que mudou (#4325) é o que acontece
 * quando ninguém está olhando: nada.
 *
 * ─── Por que ele voltou a valer só FORA do Inbox (#5403) ───────────────────
 * O mesmo número aparece no shell inteiro (`components/shell/ContadorDaFila.tsx`)
 * e o canal que entrega os eventos de `conversations` só é montado em
 * `components/inbox/InboxLayout.tsx`. Onde não há evento, a rede de segurança
 * lenta deixaria o aviso "conversas esperando uma pessoa" mais devagar do que
 * era — e ele existe justamente para quem está fora do Inbox ver a passagem da
 * IA. A escolha é feita em `lerCanalDaListaMontado`, abaixo.
 */
export const INTERVALO_DAS_CONTAGENS_MS = 30_000;

/**
 * A REDE DE SEGURANÇA de quem TEM o canal montado (o Inbox): o evento é o
 * motor do número, este relógio só cobre o caso de o Realtime cair sem a pessoa
 * perceber. Com o canal morto em silêncio quem cura o badge é o vigia de 45 s
 * da lista (ver `useConversationsRealtime`), não este intervalo.
 */
export const INTERVALO_DE_SEGURANCA_MS = 300_000;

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
 * ─── UMA REQUISIÇÃO POR RECORTE, E A VELHA NUNCA DERRUBA A NOVA (#4325) ─────
 *
 * Duas chamadas para a MESMA URL não podem virar duas requisições. Sem isto,
 * elas viram: `refetchInterval` e a invalidação por evento se cruzam, e o
 * `invalidateQueries` do react-query CANCELA a busca em curso (`cancelRefetch`
 * é o padrão) para começar outra — dois GET, e o primeiro é trabalho pago no
 * servidor para ser jogado fora. É o mesmo defeito que
 * `hooks/inbox/recargaDasConversas.ts` já consertou para a LISTA, agora no
 * caminho das contagens, onde cada GET custa a varredura da organização.
 *
 * A promessa em voo, por URL, resolve isso na origem: quem chega enquanto há
 * requisição aberta ESPERA por ela e recebe a mesma resposta — inclusive quem
 * foi reiniciado pelo react-query, porque o `queryFn` devolve a promessa viva
 * em vez de abrir outra.
 *
 * E a ordem? Uma requisição que já estava na estrada pode resolver DEPOIS de
 * outra mais nova do mesmo recorte (o crachá pede `?somente=fila`, as abas
 * pedem a contagem completa; os dois recortes são o mesmo conjunto de
 * filtros). Sem guarda, a resposta velha do crachá escreveria `fila = 5` por
 * cima da `fila = 3` que a contagem completa acabou de trazer — dois números
 * diferentes para a mesma coisa na mesma tela. Cada resposta carrega a
 * sequência em que foi PEDIDA, e só entra a que for mais nova que a última
 * aplicada ao recorte; a atrasada devolve o que já está aplicado.
 *
 * O registro é por RECORTE (organização + filtros), não por URL: é o conjunto
 * que a tela compara entre si. `APLICADAS` guarda os DOIS números que a tela
 * desenha — não o payload inteiro —, porque a LEVE também precisa entrar no
 * registro: sem isso a guarda só protegia num sentido (a leve nunca era a
 * "aplicada", então uma completa atrasada passava por cima dela), e o mapa não
 * cresce com o tempo — no máximo um punhado de recortes por sessão.
 *
 * Duas completas do MESMO recorte e da MESMA URL não se sobrepõem: a de baixo
 * devolve a promessa da de cima (`COMPLETAS_EM_VOO`). O caso vivo da guarda é
 * completo × leve — e duas completas de URLs diferentes que caem no mesmo
 * recorte (é aí que a mais velha poderia voltar com o número do passado).
 * Nada disto roda no servidor: `queryFn` só é chamado no cliente (a contagem
 * nunca é pré-buscada no SSR — ver `hooks/ui/useDepoisDeMontar`).
 */
type PedidoEmVoo<T> = {
  promessa: Promise<T>;
  /** Chegou pedido novo enquanto esta busca está na estrada: uma extra depois. */
  suja: boolean;
  buscar: () => Promise<T>;
};

const COMPLETAS_EM_VOO = new Map<string, PedidoEmVoo<ConversationCounts>>();
const LEVES_EM_VOO = new Map<string, PedidoEmVoo<ContagemDaFila>>();
/** O que já foi aplicado ao recorte: a sequência e os dois números da tela. */
const APLICADAS = new Map<string, { seq: number; fila?: number; unassigned?: number }>();
let sequenciaDaContagem = 0;

/**
 * O que identifica "o mesmo conjunto de números" para a guarda de ordem.
 *
 * A ORGANIZAÇÃO entra na chave, e não só a URL: a rota lê a organização ativa
 * do cookie, então a mesma URL pode ser duas perguntas diferentes — quem troca
 * de organização com uma contagem em voo não pode receber a resposta da outra
 * empresa (e muito menos reaproveitá-la como cache).
 */
function recorteDaContagem(orgId: string | null, sufixo: string): string {
  return `${orgId ?? ""}|${sufixo}`;
}

/** A chave da requisição em voo: o recorte E o pedido, porque um serve o outro. */
function chaveDoPedido(recorte: string, url: string): string {
  return `${recorte}|${url}`;
}

/**
 * A junção de pedidos para a MESMA pergunta — e sem engolir a escrita que
 * invalidou a contagem com uma requisição já em voo.
 *
 * Quem chega enquanto há busca na estrada recebe a mesma promessa (uma
 * requisição só), MAS quando o pedido vem de uma invalidação — ou de uma
 * chamada direta, sem a marca do react-query — o estado vira SUJO. Quando a
 * busca atual termina, UMA busca nova começa, depois da última invalidação, e
 * agrupa todos os pedidos do meio: duas invalidações durante a mesma
 * requisição em voo geram uma única busca extra. É o mesmo desenho do
 * `descarregar` de `recargaDasConversas.ts`: esperar a que já está na estrada
 * e só então recarregar, em vez de devolver a resposta de antes da escrita.
 */
function pedirJunto<T>(
  mapa: Map<string, PedidoEmVoo<T>>,
  chave: string,
  buscar: () => Promise<T>,
  invalidada: boolean,
  executar: (buscarAgora: () => Promise<T>) => Promise<T>,
): Promise<T> {
  const existente = mapa.get(chave);
  if (existente) {
    if (invalidada) {
      existente.suja = true;
      existente.buscar = buscar;
    }
    return existente.promessa;
  }
  const estado = { suja: false, buscar } as PedidoEmVoo<T>;
  const promessa = (async () => {
    let resultado = await executar(estado.buscar);
    while (estado.suja) {
      estado.suja = false;
      resultado = await executar(estado.buscar);
    }
    return resultado;
  })().finally(() => {
    if (mapa.get(chave) === estado) mapa.delete(chave);
  });
  estado.promessa = promessa;
  mapa.set(chave, estado);
  return promessa;
}

/**
 * A contagem COMPLETA, sem repetir requisição.
 *
 * `buscar` só é chamado quando não há nada em voo para esta URL. Quando há, a
 * promessa existente é devolvida — quem chamou de novo recebe a resposta da
 * primeira, que é exatamente a mesma pergunta. Se o pedido novo veio de uma
 * invalidação pós-escrita (`invalidada`), a junção marca o estado como sujo e
 * faz uma busca extra quando a atual terminar (ver `pedirJunto`).
 */
export function pedirContagemCompleta(
  recorte: string,
  url: string,
  buscar: () => Promise<ConversationCounts>,
  invalidada = true,
): Promise<ConversationCounts> {
  const chave = chaveDoPedido(recorte, url);
  return pedirJunto(COMPLETAS_EM_VOO, chave, buscar, invalidada, async (buscarAgora) => {
    const minha = ++sequenciaDaContagem;
    const dados = await buscarAgora();
    const aplicada = APLICADAS.get(recorte);
    const fila = dados.fila ?? dados.unassigned;
    // Chegou atrasada: o recorte já tem número mais novo. Devolve o que está
    // aplicado NOS DOIS NÚMEROS que a tela desenha, sem voltar no tempo — e
    // mantém as outras abas desta resposta, que não têm número concorrente.
    if (aplicada && minha < aplicada.seq) {
      return {
        ...dados,
        fila: aplicada.fila ?? fila,
        unassigned: aplicada.unassigned ?? fila,
      } as ConversationCounts;
    }
    APLICADAS.set(recorte, { seq: minha, fila, unassigned: dados.unassigned ?? fila });
    return dados;
  });
}

/**
 * A contagem LEVE (o crachá da Fila), que é um RECORTE da completa.
 *
 * Se a completa do mesmo recorte já está na estrada, o crachá espera por ela e
 * lê os dois campos que desenha — a rota leve devolve exatamente
 * `fila`/`unassigned` do mesmo `placar`, então derivar não muda o número, e a
 * tela do Inbox deixa de pagar duas requisições para o mesmo recorte. A espera
 * é refeita a cada volta da junção: se a completa ganhou uma busca extra, a
 * leve também recebe o número de depois da escrita.
 */
export function pedirContagemDaFila(
  recorte: string,
  urlLeve: string,
  urlCompleta: string,
  buscarLeve: () => Promise<ContagemDaFila>,
  invalidada = true,
): Promise<ContagemDaFila> {
  const chaveLeve = chaveDoPedido(recorte, urlLeve);
  const chaveCompleta = chaveDoPedido(recorte, urlCompleta);
  return pedirJunto(LEVES_EM_VOO, chaveLeve, buscarLeve, invalidada, async (buscarLeveAgora) => {
    const daCompleta = COMPLETAS_EM_VOO.get(chaveCompleta);
    if (daCompleta) {
      const dados = await daCompleta.promessa;
      const fila = dados.fila ?? dados.unassigned;
      return { fila, unassigned: dados.unassigned ?? fila };
    }
    // Esperar a completa não é pedido novo: só a leve que de fato busca ganha
    // sequência, senão ela passaria à frente da completa que a alimenta.
    const minha = ++sequenciaDaContagem;
    const dados = await buscarLeveAgora();
    const fila = dados.fila ?? dados.unassigned;
    const aplicada = APLICADAS.get(recorte);
    if (aplicada && minha < aplicada.seq) {
      const f = aplicada.fila ?? aplicada.unassigned ?? fila;
      return { fila: f, unassigned: aplicada.unassigned ?? f };
    }
    // A leve TAMBÉM entra no registro: sem isto, uma completa atrasada logo
    // depois passaria por cima deste número com o do passado.
    APLICADAS.set(recorte, { seq: minha, fila, unassigned: dados.unassigned ?? fila });
    return { fila, unassigned: dados.unassigned ?? fila };
  });
}

/**
 * A chave do react-query da contagem (#4326, item 2).
 *
 * As duas leituras — a completa, das abas, e a leve, do crachá — têm entradas
 * SEPARADAS (uma resposta não pode servir de cache para a outra, porque o
 * recorte é outro), mas obrigatoriamente da MESMA família: sete invalidações do
 * inbox buscam por prefixo `["conversation-counts"]` e o contador tem de cair na
 * hora em que a pessoa lê uma conversa. Por isso o discriminador do modo leve é
 * o ÚLTIMO elemento, e não o primeiro.
 */
export function chaveDaContagem(orgId: string | null, sufixo: string, somenteFila: boolean) {
  return somenteFila
    ? (["conversation-counts", orgId, sufixo, "fila"] as const)
    : (["conversation-counts", orgId, sufixo] as const);
}

/**
 * De quanto em quanto tempo perguntar as contagens — `false` com a aba do
 * navegador oculta. Vale para TODA contagem da casca, para nenhuma ficar com
 * relógio próprio.
 *
 * O CANAL DA LISTA ESTÁ MONTADO? (#5403) COM ele (dentro do Inbox), o motor do
 * número é o evento e o relógio pode ser a rede de 5 min. SEM ele (badge do
 * shell em qualquer tela fora do Inbox), não há evento que chegue até aqui: a
 * cadência é de 30 s.
 *
 * `useSyncExternalStore` pela mesma razão da visibilidade: o snapshot do
 * servidor é determinístico (`false`) e o do cliente só é lido depois da
 * montagem — inicializador de estado que lê o navegador divergiria do HTML.
 */
export function useIntervaloDasContagens(): number | false {
  const documentoVisivel = useDocumentoVisivel();
  const canalDaListaMontado = useSyncExternalStore(
    assinarCanalDaLista,
    lerCanalDaListaMontado,
    () => false,
  );
  if (!documentoVisivel) return false;
  return canalDaListaMontado ? INTERVALO_DE_SEGURANCA_MS : INTERVALO_DAS_CONTAGENS_MS;
}

/**
 * Contagens por visão do inbox (G4-02). O endpoint usa o client RLS-scoped —
 * um agent em modo own* recebe a contagem do seu escopo, não o total da org.
 *
 * O terceiro argumento escolhe o RECORTE (#4326, item 2): sem ele a resposta é a
 * completa, das abas do Inbox; com `somenteFila: true` é só o número do crachá.
 * Os tipos dizem isso — o leve não promete `mine`/`all`.
 */
export function useConversationCounts(
  orgId: string | null,
  filtros?: FiltrosDaContagem,
  opcoes?: OpcoesDaContagem & { somenteFila?: false },
): UseQueryResult<ConversationCounts>;
export function useConversationCounts(
  orgId: string | null,
  filtros: FiltrosDaContagem | undefined,
  opcoes: OpcoesDaContagem & { somenteFila: true },
): UseQueryResult<ContagemDaFila>;
export function useConversationCounts(
  orgId: string | null,
  filtros: FiltrosDaContagem = {},
  opcoes: OpcoesDaContagem = {},
) {
  const intervalo = useIntervaloDasContagens();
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
  const somenteFila = opcoes.somenteFila === true;
  // O `?somente=fila` viaja DEPOIS dos filtros, e é o único parâmetro que o
  // crachá acrescenta: os filtros auxiliares (não lidos, marcador, canal) são os
  // mesmos, porque a Fila tem de contar o mesmo que a aba mostra.
  const urlCompleta = `/api/v1/conversations/counts${sufixo ? `?${sufixo}` : ""}`;
  const urlLeve = `${urlCompleta}${sufixo ? "&" : "?"}somente=fila`;
  /** O conjunto de números que esta tela compara entre si — ver `APLICADAS`. */
  const recorte = recorteDaContagem(orgId, sufixo);

  return useQuery<ConversationCounts | ContagemDaFila>({
    // ⚠️ OS FILTROS ENTRAM NA CHAVE. Sem isso o react-query devolveria a contagem
    // guardada para OUTRO conjunto de filtros, sem ir ao servidor — e o badge
    // voltaria a mentir, agora pelo cache. Seria o mesmo defeito por outra porta.
    //
    // O modo leve tem chave PRÓPRIA, e ela começa pelo MESMO prefixo
    // (`conversation-counts`): as sete invalidações do inbox
    // (`useMarkAsRead`, `useBulkConversations`, `useParticipacoesRealtime`…)
    // buscam por prefixo, e um primeiro segmento diferente deixaria o crachá com
    // o número velho até o próximo tique de 30 s — depois de ler uma conversa, o
    // contador tem de cair na hora. O discriminador vai no FIM, para a chave do
    // modo completo ficar byte a byte como era.
    queryKey: chaveDaContagem(orgId, sufixo, somenteFila),
    enabled: !!orgId,
    // #4325: nada de refazer as cegas. Com o documento oculto o intervalo é
    // `false` (desarmado), e a garantia não fica dependendo de default de
    // biblioteca: `refetchIntervalInBackground: false` é declarado aqui.
    // Com o canal montado a rede é de 5 min (o evento é o motor); sem ele, os
    // 30 s de sempre (#5403).
    refetchIntervalInBackground: false,
    refetchInterval: intervalo,
    // #4325: a requisição é ÚNICA por recorte enquanto está em voo, e uma
    // resposta que chega fora de ordem não volta o número para trás — as duas
    // regras moram em `pedirContagemCompleta`/`pedirContagemDaFila`, acima.
    // A invalidação pós-escrita chega aqui com a query marcada como
    // `isInvalidated`: esse é o sinal de que o pedido em voo precisa deixar o
    // estado sujo e sofrer UMA busca extra depois de terminar. Duas leituras
    // simultâneas (dois `refetch()` no mesmo tique, sem invalidação) continuam
    // virando uma requisição só.
    queryFn: ({ client, queryKey }) => {
      const invalidada = client.getQueryState(queryKey)?.isInvalidated === true;
      return somenteFila
        ? pedirContagemDaFila(
            recorte,
            urlLeve,
            urlCompleta,
            () => apiClient.get<{ data: ContagemDaFila }>(urlLeve).then((r) => r.data),
            invalidada,
          )
        : pedirContagemCompleta(
            recorte,
            urlCompleta,
            () => apiClient.get<{ data: ConversationCounts }>(urlCompleta).then((r) => r.data),
            invalidada,
          );
    },
  });
}
