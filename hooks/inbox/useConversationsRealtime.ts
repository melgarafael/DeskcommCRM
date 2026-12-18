"use client";
import { hashKey, useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { useRealtimeChannel } from "@/hooks/realtime/useRealtimeChannel";
import { useRefetchDeSeguranca } from "@/hooks/realtime/useRefetchDeSeguranca";
import {
  agendarRecargaDasConversas,
  agendarAtualizacaoDasContagens,
  marcarCanalDaListaMontado,
} from "@/hooks/inbox/recargaDasConversas";
import { aplicarAtualizacaoNaLista } from "@/lib/inbox/atualizacao-da-lista";
import { apiClient } from "@/lib/api/client";
import { showApiError } from "@/components/feedback/ApiErrorToast";
import {
  type ModoDeEtiqueta,
  marcadoresEscolhidos,
} from "@/lib/inbox/marcador-da-conversa";
import type { Conversation } from "@/lib/types/messaging";
import { ehAFila, type ComandoDoBanco } from "@/lib/inbox/comando-da-conversa";

export interface ContactSummary {
  id: string;
  display_name: string | null;
  name: string | null;
  /** Nome salvo na agenda do celular. SÓ A EQUIPE vê (`rotuloParaAEquipe`); nunca vai em mensagem.
   *  Opcional: conversas em cache de antes do campo existir. */
  address_book_name?: string | null;
  phone_number: string | null;
  tags: string[];
  is_blocked: boolean;
  is_anonymized: boolean;
  /** Spec 21: lido da coluna, nunca de etiqueta (o selo "Pessoal" da fatia 3 lê daqui). */
  is_personal: boolean;
  /**
   * Issue 3005: o papel do contato — `cliente` (default do banco) ou
   * `fornecedor`. Lido da COLUNA, nunca de etiqueta: o selo do painel continua
   * a verdade mesmo quando alguém remove a tag `fornecedor`.
   * Opcional: conversas em cache de antes do campo existir.
   */
  contact_type?: string | null;
  /** Caminho da foto no bucket privado. A tela nunca usa este valor como src —
   *  só para saber SE existe foto; a imagem vem de /api/v1/contacts/{id}/avatar,
   *  que assina a URL. Opcional: conversas em cache de antes do campo existir. */
  avatar_storage_path?: string | null;
  /**
   * A trava irrevogável pelo agente: ligada, NENHUM envio automático sai (o
   * guard de before-send lê esta coluna). É o sinal mais honesto de "a pessoa
   * está no comando desta conversa" — e o que decide se o botão de devolver o
   * atendimento aparece. Opcional: conversas em cache de antes do campo existir.
   */
  force_human?: boolean | null;
}

/**
 * O número POR ONDE a conversa entrou.
 *
 * Não é o número do cliente — é o da empresa. Com um canal só a distinção não
 * existe; com dois, saber por qual linha a pessoa escreveu é o que decide o tom
 * da resposta e qual número ela vai ver respondendo.
 */
export interface ChannelSummary {
  phone_number: string | null;
  display_name: string | null;
  /**
   * Quem impõe a regra deste número. A tela NÃO interpreta este valor — ela o
   * entrega a `estadoDaJanela` (lib/channels), que decide se há relógio a
   * mostrar. Ler o campo não é nomear o provider; o `if (provider === ...)` é
   * que a doutrina proíbe, e ele mora atrás do seam.
   */
  provider: string | null;
  social_platform?: string | null;
}

export type ConversationWithContact = Conversation & {
  contacts?: ContactSummary | null;
  channel_sessions?: ChannelSummary | null;
  /**
   * O nome de quem atende, resolvido no servidor.
   *
   * Opcional e nulável, e as duas coisas significam algo diferente: ausente é
   * resposta em cache de antes deste campo existir; `null` é um estado DECLARADO
   * — self-host sem service role, ou lookup que falhou (ver
   * `lib/users/nome-do-atendente.ts`). Nenhum dos dois quer dizer "sem
   * responsável": o dono é o `assigned_to_user_id`, o nome é a cortesia.
   */
  assigned_to_user_name?: string | null;
};

/** O vocabulário de LEITURA (7), que inclui os dois estados que só o motor escreve. */
export type StatusDeConversa =
  | "open"
  | "pending"
  | "resolved"
  | "claimed"
  | "ai_handling"
  | "closed"
  | "archived";

export interface ConversationsFilters {
  /** Um status ou vários — a aba Fila precisa de dois (open + pending). */
  status?: StatusDeConversa | readonly StatusDeConversa[];
  /** Esconde fechadas/arquivadas — ver `exclude_finished` no schema da rota. */
  exclude_finished?: boolean;
  /** Esconde SÓ as arquivadas (#5619) — ver `exclude_archived` no schema. */
  exclude_archived?: boolean;
  assigned_to?: "me" | "unassigned" | string;
  /**
   * QUEM MANDA na conversa — o filtro que as abas Fila e Automático passaram a
   * usar (migration 0203). Pergunta diferente de `status`: aquele é ciclo de
   * vida, este é quem responde a próxima mensagem do cliente.
   */
  comando?: readonly ComandoDoBanco[];
  /** A ordem da Fila — `recentes` põe o contato que acabou de chegar em cima. */
  ordem_fila?: "espera" | "recentes";
  search?: string;
  /**
   * ONDE a busca casa (#6569) — só vale com `search`. A Inbox pede as duas
   * respostas separadas: `contato` (nome ou telefone) num bloco em cima e
   * `mensagem` (texto) embaixo. Ausente = as duas misturadas, como antes.
   */
  busca_em?: "contato" | "mensagem";
  /**
   * Só as que têm mensagem não lida para o dono. Vai ao BANCO — migration nenhuma,
   * a coluna `unread_count_for_assignee` já existe.
   */
  unread?: boolean;
  channel_session_id?: string;
  /**
   * A FILA (#3876): só as conversas classificadas neste setor. O `set` da
   * serialização é a metade que o typecheck não pega — campo no tipo sem a linha
   * do `qs.set` faz o seletor mudar de valor e a lista não mudar.
   */
  sector_id?: string;
  /**
   * A etiqueta, ou VÁRIAS (#1274).
   *
   * `string` continua aceito porque é o que o resto da tela (e qualquer chamada
   * antiga) produz. A lista sai na URL por `append`, nunca por `set` — com
   * `set`, a segunda etiqueta substituiria a primeira e a tela mostraria duas
   * escolhas filtrando por uma.
   */
  tag?: string | readonly string[];
  /** E ou OU entre as etiquetas escolhidas (#1274). `e` é o padrão. */
  tagMode?: ModoDeEtiqueta;
  /** A aba "Grupos" do inbox (Task 10). Ausente = sem filtro, mostra tudo. */
  is_group?: boolean;
  /**
   * A aba "Pessoal" (#4434). `true` INVERTE a exclusão da spec 21: a lista
   * devolve só o pessoal de quem chama. Ausente = o padrão de sempre — pessoal
   * fora da lista de trabalho.
   */
  pessoais?: boolean;
}

interface ListResponse {
  consultaIniciadaEm?: number;
  data: ConversationWithContact[];
  meta?: { cursor?: string | null; has_more?: boolean };
}

/**
 * Uma página da lista de conversas. Compartilhada pela lista e pelo bloco de
 * CONTATOS da busca (#6569): os dois pedidos montam a URL pela MESMA régua, e
 * um filtro novo não pode chegar a um e faltar no outro.
 */
async function lerPaginaDaLista(
  filters: ConversationsFilters,
  pageParam: string | undefined,
  signal: AbortSignal,
): Promise<ListResponse> {
  const qs = new URLSearchParams();
  // Lista vira `open,pending`; valor único continua saindo como antes.
  if (filters.status) {
    const lista: readonly StatusDeConversa[] =
      typeof filters.status === "string" ? [filters.status] : filters.status;
    qs.set("status", lista.join(","));
  }
  // O `qs.set` é metade do trabalho, e é a metade que o typecheck NÃO pega:
  // com o campo no tipo e sem esta linha, a aba Fila pediria filtro nenhum e
  // mostraria a lista inteira — parecendo funcionar.
  if (filters.comando && filters.comando.length > 0) {
    qs.set("comando", filters.comando.join(","));
  }
  if (filters.ordem_fila) qs.set("ordem_fila", filters.ordem_fila);
  if (filters.exclude_finished) qs.set("exclude_finished", "true");
  if (filters.exclude_archived) qs.set("exclude_archived", "true");
  if (filters.assigned_to) qs.set("assigned_to", filters.assigned_to);
  if (filters.search) qs.set("search", filters.search);
  if (filters.search && filters.busca_em) qs.set("busca_em", filters.busca_em);
  if (filters.unread) qs.set("unread", "true");
  if (filters.channel_session_id) qs.set("channel_session_id", filters.channel_session_id);
  // A FILA (#3876) — ver o comentário do campo em `ConversationsFilters`.
  if (filters.sector_id) qs.set("sector_id", filters.sector_id);
  // `append`, e não `set` (#1274): o filtro aceita várias etiquetas e cada
  // uma viaja como um `tag` repetido — que é o que a rota lê com `getAll`.
  for (const marcador of marcadoresEscolhidos(
    typeof filters.tag === "string" ? [filters.tag] : (filters.tag ?? []),
  ))
    qs.append("tag", marcador);
  // O `modo` só sai quando é `ou`: `e` é o padrão e não precisa viajar, e um
  // `&modo=e` colado num link de hoje mudaria a URL sem mudar o sentido.
  if (filters.tagMode === "ou") qs.set("modo", "ou");
  if (filters.is_group !== undefined) qs.set("is_group", filters.is_group ? "true" : "false");
  // A aba "Pessoal" (#4434). Só viaja quando LIGADA: ausente é o padrão de
  // sempre (pessoal fora da lista), e um `&pessoais=false` colado num link
  // de hoje mudaria a URL sem mudar o sentido.
  if (filters.pessoais) qs.set("pessoais", "true");
  if (pageParam) qs.set("cursor", pageParam);
  qs.set("limit", "50");
  try {
    // O `signal` do react-query VAI JUNTO (#4508).
    //
    // Sem ele, desistir desta lista não desistia da REQUISIÇÃO: o `fetch`
    // seguia em voo, e quem trocou de aba (ou de filtro, ou de tela) pagava
    // a espera inteira — até 10 s por tentativa — para depois DESCARTAR a
    // resposta. Medido nos testes deste arquivo: sem o repasse, o `fetch`
    // da lista nunca era abortado e a promessa da consulta ficava pendente
    // até o timeout do cliente HTTP.
    //
    // O `apiClient` já sabia cancelar (`RequestOpts.signal`, e o `catch`
    // dele propaga abort do chamador sem repetir) — o que faltava era a
    // lista entregar o dela.
    const consultaIniciadaEm = performance.now();
    const resposta = await apiClient.get<ListResponse>(`/api/v1/conversations?${qs.toString()}`, { signal });
    return { ...resposta, consultaIniciadaEm };
  } catch (err) {
    // Aborto de quem chamou não é falha da API: não há motivo a mostrar, e
    // o `showApiError` transformaria um cancelamento em toast de erro.
    if (!signal.aborted) showApiError(err);
    throw err;
  }
}

/**
 * A TROCA DE CHAVE QUE É A MESMA LISTA (#2366): os dois lados são a Fila e só o
 * `comando` mudou — é o `automatico-ativo` respondendo (`comandosDaFila`), não
 * uma escolha de quem usa a tela. Qualquer outra troca (aba, busca, etiqueta,
 * canal) é OUTRA lista, e mostrar a anterior enquanto a nova carrega põe na
 * tela linhas que não são da aba — clicáveis, e numeradas como Fila.
 */
export function soMudouOAutomaticoDaFila(
  anterior: ConversationsFilters,
  atual: ConversationsFilters,
): boolean {
  const { comando: _comandoAnterior, ...restoAnterior } = anterior;
  const { comando: _comandoAtual, ...restoAtual } = atual;
  return ehAFila(anterior) && ehAFila(atual) && hashKey([restoAnterior]) === hashKey([restoAtual]);
}

export function useConversationsRealtime(
  filters: ConversationsFilters,
  orgId: string | null,
  /**
   * A CHAVE AINDA NÃO É A DEFINITIVA (#2365) — `false` segura a consulta.
   *
   * A Fila monta o `comando` a partir de um fato org-wide ASSÍNCRONO
   * (`/ai/automatico-ativo`). Consultar antes de o fato chegar era o que
   * produzia DUAS buscas em série pela MESMA lista: a primeira saía com
   * `aguardando`, a resposta do fato trocava a chave para
   * `aguardando,automatico` e a primeira resposta era DESCARTADA — medido no
   * trace do #2360 (run 37340942770): 1091ms + 896ms, com a lista fora da tela
   * no meio. Segurar a consulta até a chave ficar pronta custa a espera do fato
   * (a MESMA pergunta que a tela já faz, deduplicada pelo react-query) e devolve
   * UMA requisição com o filtro definitivo.
   */
  habilitada = true,
) {
  const qc = useQueryClient();
  const queryKey = useMemo(() => ["conversations", filters] as const, [filters]);

  /**
   * O CANAL ESTÁ NA ÁRVORE — e o badge precisa saber (#5403).
   *
   * `useConversationCounts` é montado pelo shell em TODA tela, mas este canal
   * só existe dentro do Inbox: é ele que decide se o relógio do badge pode ser
   * lento (o evento é o motor) ou se tem de continuar nos 30 s de sempre. O
   * desregistro vem da própria limpeza do efeito, então sair do Inbox devolve o
   * badge à cadência antiga na mesma navegação.
   */
  useEffect(() => (orgId ? marcarCanalDaListaMontado() : undefined), [orgId]);

  const query = useInfiniteQuery({
    queryKey,
    enabled: habilitada,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => lerPaginaDaLista(filters, pageParam, signal),
    getNextPageParam: (last) =>
      last.meta?.has_more && last.meta.cursor ? last.meta.cursor : undefined,
    // Mesma razão do hilo de mensagens: o inbox é a tela em que a informação
    // chega de fora enquanto ninguém olha, e voltar para a aba é quando a
    // defasagem aparece. Segunda rede — a primeira é o Realtime.
    refetchOnWindowFocus: true,
    // #2366 — A LISTA NÃO VOLTA AO SKELETON NUM REFETCH.
    //
    // A chave desta query muda depois de a primeira resposta chegar: quando
    // `/ai/automatico-ativo` responde, `comandosDaFila` troca `aguardando` por
    // `aguardando,automatico` e o react-query abre uma query NOVA, que nasce
    // sem dado. Sem isto a primeira resposta é DESCARTADA, a tela cai no
    // skeleton e um segundo GET sai ~2 s depois — medido no trace do #2360
    // (run 37340942770): 1 a 3 s de tela vazia a cada carga do inbox.
    //
    // A lista anterior fica na tela até a chave nova responder (ou falhar) SÓ
    // nessa troca (`soMudouOAutomaticoDaFila`). O `keepPreviousData` puro valia
    // para toda troca de chave: trocar de aba ou de busca mostrava a lista
    // anterior, sem aviso, enquanto a nova carregava. Nas outras trocas o
    // `isLoading` volta e o skeleton aparece — ali ele tem o que dizer.
    placeholderData: (anterior, queryAnterior) =>
      queryAnterior && soMudouOAutomaticoDaFila(queryAnterior.queryKey[1], filters)
        ? anterior
        : undefined,
  });

  /**
   * O EVENTO DE UMA CONVERSA NÃO DECLARA A LISTA INTEIRA VELHA (#2366).
   *
   * `aplicarAtualizacaoNaLista` resolve o caso comum — `UPDATE` de uma conversa
   * que está na tela — mesclando a linha no lugar, sem rede e sem estado de
   * carregamento. Ele devolve `false` só quando a resposta não está no evento:
   * conversa nova, conversa fora da lista (pode ter entrado no filtro), evento
   * que muda a POSIÇÃO da linha (reordenar é da rota), lista ainda sem dado, ou
   * filtro que depende do join do contato (busca/etiqueta). Aí a recarga
   * agrupada continua, como antes.
   */
  const onChange = useCallback(
    (payload: unknown) => {
      // #4325 (terceira fatia): o MESMO evento que move a lista muda o badge —
      // mensagem, dono, fila, status. A contagem é agendada para TODA entrega,
      // inclusive a que só mescla a linha na tela (`return` logo abaixo), que
      // antes não tocava o número: ele esperava o próximo tique de 30 s. O
      // relógio do hook virou rede de segurança de 5 min; o motor é o evento.
      agendarAtualizacaoDasContagens(qc);
      if (aplicarAtualizacaoNaLista(qc, queryKey, filters, payload)) return;
      agendarRecargaDasConversas(qc);
    },
    [qc, queryKey, filters],
  );

  // G4-01 (visibility_mode): a subscription postgres_changes HERDA a RLS de
  // SELECT de `conversations` — o Supabase Realtime avalia as policies do usuário
  // autenticado antes de entregar cada change (docs: "Realtime respects RLS
  // policies"; requer a tabela na publication `supabase_realtime` + REPLICA
  // IDENTITY, já configurados na migration 0025). Como a policy `conversations_select`
  // (migration 0035) agora aplica fn_can_view_conversation(role + visibility_mode +
  // assigned_to), um agent NÃO recebe changes de conversa fora do seu escopo, mesmo
  // com o filtro amplo `organization_id=eq.<org>` abaixo. Prova do filtro em
  // tests/invariants/gov-5-visibility-scope.test.ts (SELECT sob role agent = 0 rows
  // para conversa de outro atendente — o mesmo SELECT que o Realtime executa).
  const { status: realtimeStatus, ultimaEntrega } = useRealtimeChannel({
    name: orgId ? `inbox-${orgId}` : "inbox-disabled",
    postgresChanges: orgId
      ? {
          event: "*",
          schema: "public",
          table: "conversations",
          filter: `organization_id=eq.${orgId}`,
        }
      : undefined,
    onChange,
    enabled: !!orgId,
    queryKeys: [queryKey, ["conversation-counts"]],
  });

  /**
   * A REDE DE SEGURANÇA — o inbox era a única tela viva que não tinha.
   *
   * O board e a linha do tempo do lead já a usavam; a lista de conversas só
   * tinha `refetchOnWindowFocus`, que exige a pessoa TROCAR DE ABA para
   * ressincronizar. Só que o inbox é a tela em que se fica parado olhando: com
   * o canal morto e a aba em foco, ela ficava congelada indefinidamente num
   * passado que parece presente — e o único conserto era o F5, que foi
   * exatamente o sintoma relatado.
   *
   * A assinatura é a contagem de conversas mais o maior `last_message_at`: é
   * sensível a tudo que o canal deveria ter trazido (conversa nova, mensagem
   * nova numa existente) e barata de calcular. `updated_at` não serviria
   * sozinho — o que muda a ordem da lista é a última mensagem.
   */
  const seguranca = useRefetchDeSeguranca<{ pages: ListResponse[] }>({
    queryKey,
    assinatura: (d) => {
      const conversas = d?.pages.flatMap((p) => p.data) ?? [];
      let maior = "";
      for (const c of conversas) {
        const t = c.last_message_at ?? "";
        if (t > maior) maior = t;
      }
      return `${conversas.length}:${maior}`;
    },
    ultimaEntrega,
    enabled: !!orgId,
  });

  /**
   * A CURA DO BADGE JUNTO COM A LISTA (#5403).
   *
   * `useRefetchDeSeguranca` confere a lista a cada 45 s e sabe quando o canal
   * PERDEU entrega: o servidor mudou e o socket não trouxe nada. Nesse instante
   * a lista é curada — e o badge não pode ficar para trás, porque ele depende
   * dos MESMOS eventos e está tão defasado quanto a lista estava. Sem isto, o
   * caso "canal assinado e mudo" cura a lista em 45 s e deixa o número parado
   * até a rede de segurança de 5 min: a tela mostraria a conversa nova na lista
   * e o badge antigo no menu.
   *
   * Só na PERDA, nunca em toda conferência: conferência sem divergência é o
   * canal funcionando, e aí quem atualiza o número é o evento. Invalidar a
   * família aqui dentro mantém a regra do PR — evento move o badge, o relógio é
   * só rede — e a invalidação é imediata, não pela janela de 10 s: o atraso já
   * aconteceu, e ele é medido pelo relógio do vigia.
   */
  const perdasVistas = useRef(0);
  const divergencias = seguranca.divergencias;
  useEffect(() => {
    // `>` e não `<=`: dublê de teste que devolve `{}` (sem `divergencias`) não
    // pode disparar uma invalidação por montagem — e `null`/`undefined` não é
    // perda, é ausência de medição.
    if (!(divergencias > perdasVistas.current)) return;
    perdasVistas.current = divergencias;
    void qc.invalidateQueries({ queryKey: ["conversation-counts"] });
  }, [divergencias, qc]);

  return { ...query, realtimeStatus, seguranca };
}

/**
 * O bloco CONTATOS da busca da Inbox (#6569): as conversas cujo contato casou
 * pelo nome ou pelo telefone, pedidas à parte para virem PRIMEIRO. A lista de
 * baixo pede `busca_em=mensagem` e já exclui estas.
 *
 * Sem canal de tempo real próprio, de propósito: o canal `inbox-<org>` é um só
 * por organização, e a chave começa com `"conversations"`, então a recarga que
 * o canal da lista agenda (`agendarRecargaDasConversas`) já alcança este bloco.
 * As páginas têm a MESMA forma da lista, porque a recarga também reescreve
 * `["conversations"]` em lugar (`setQueriesData`).
 */
export function useContatosDaBusca(filters: ConversationsFilters, habilitada: boolean) {
  const filtrosDoBloco = useMemo<ConversationsFilters>(
    () => ({ ...filters, busca_em: "contato" }),
    [filters],
  );
  return useInfiniteQuery({
    queryKey: ["conversations", filtrosDoBloco] as const,
    enabled: habilitada && Boolean(filters.search),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => lerPaginaDaLista(filtrosDoBloco, pageParam, signal),
    getNextPageParam: (last) =>
      last.meta?.has_more && last.meta.cursor ? last.meta.cursor : undefined,
    refetchOnWindowFocus: true,
  });
}
