"use client";
import { ehAFila, esperaDaConversa } from "@/lib/inbox/comando-da-conversa";
import { Fragment, useEffect, useMemo, useCallback } from "react";
import { useT } from "@/hooks/i18n/useT";
import { useLocaleDeData } from "@/hooks/i18n/useLocaleDeData";
import type { InfiniteData, UseInfiniteQueryResult } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useDepoisDeMontar } from "@/hooks/ui/useDepoisDeMontar";
import { Check } from "@/lib/ui/icons";
import { useChannelSessions } from "@/hooks/channels/useChannelSessions";
import { useConversasComMencao } from "@/hooks/inbox/useConversasComMencao";
import { desmarcarConversaMencionada } from "@/lib/notifications/mencao-na-lista";
import { mesmoDiaDaLista, rotuloDoDiaDaLista } from "@/lib/inbox/dias-da-lista";

import { useAutomaticoAtivo } from "@/hooks/ai/useAutomaticoAtivo";
import { useMarcarComoExemplo } from "@/hooks/inbox/useMarcarComoExemplo";

import { ConversationListItem } from "./ConversationListItem";
import { EmptyInbox } from "@/components/empty";
import { EmptyPorFiltro } from "./EmptyPorFiltro";
import { filtrosAuxiliaresAtivos } from "@/lib/inbox/filtros-ativos";
import { textoDaFalhaDaLista } from "@/lib/inbox/falha-da-lista";
import type {
  ConversationsFilters,
  ConversationWithContact,
} from "@/hooks/inbox/useConversationsRealtime";

/**
 * O rótulo de cada bloco da busca (#6569), no tom do separador de dia. Não é
 * `sticky`: o separador de dia do celular já é, e dois rótulos presos no topo
 * se sobreporiam.
 */
const CABECALHO_DO_BLOCO = "px-4 pb-1 pt-3 text-xs font-medium text-text-muted";

interface ListResponse {
  data: ConversationWithContact[];
  meta?: { cursor?: string | null; has_more?: boolean };
}

interface Props {
  /** Query já montada no pai — evita duplicar subscription Realtime + refetch. */
  listQuery: Pick<UseInfiniteQueryResult<InfiniteData<ListResponse>, Error>,
    "data" | "error" | "fetchNextPage" | "hasNextPage" | "isError" | "isFetchingNextPage" | "isPending" | "refetch">;
  /**
   * O bloco CONTATOS da busca (#6569): conversas cujo contato casou pelo nome ou
   * telefone, desenhadas ANTES de `listQuery`, que com busca traz só o que casou
   * pelo texto das mensagens. Ausente = a lista de sempre, num bloco só.
   */
  contatosDaBusca?: Pick<UseInfiniteQueryResult<InfiniteData<ListResponse>, Error>,
    "data" | "fetchNextPage" | "hasNextPage" | "isFetchingNextPage" | "isPending">;
  filters: ConversationsFilters;
  /**
   * O instante da tela (#6512). Vem do layout, que começa no relógio do
   * servidor e só depois de hidratar passa ao do navegador — assim
   * "Aguardando há…" e a hora do canto não divergem do HTML. Ausente = linha
   * isolada em teste, cai no relógio local.
   */
  agora?: Date;
  selectedId: string | null;
  onSelect: (id: string) => void;
  /** Desliga os filtros auxiliares. Sem ele, o vazio por filtro nao oferece o botao. */
  onLimparFiltros?: () => void;
  /** Notifies parent when the visible list changes (used by keyboard nav). */
  onVisibleChange?: (ids: string[]) => void;
  /**
   * Seleção múltipla (#2484, F1). Quando `onAlternarSelecao` vem, cada linha
   * ganha a caixa de marcação e a lista oferece o "selecionar todas" — sem
   * ela, a lista é exatamente a que era.
   */
  selecionados?: Set<string>;
  onAlternarSelecao?: (id: string) => void;
  onSelecionarTodosVisiveis?: () => void;
  /**
   * Entrar no modo seleção por TOQUE LONGO no cartão (#5589). O gesto mora na
   * linha; a decisão de marcar mora no layout, que é quem conhece a seleção.
   * Ausente (computador ou sem permissão de lote) = a linha não reage ao toque.
   */
  onToqueLongoSelecao?: (id: string) => void;
  /**
   * Quem a rota `usable-for-rag` aceita (atendente para cima, ou admin de
   * plataforma fora do suporte). Sem isto a linha mostra o selo e não o
   * controle: o leitor veria um botão que só devolve 403.
   */
  podeMarcarExemplo?: boolean;
  podeAgirNaLinha?: (id: string) => boolean;
  /** Botão direito na linha. Ver `ConversationListItem`. */
  onMarcarLeitura?: (id: string, naoLida: boolean) => void;
}

export function ConversationList({
  listQuery: q,
  contatosDaBusca,
  filters,
  agora,
  selectedId,
  onSelect,
  onVisibleChange,
  onLimparFiltros,
  selecionados,
  onAlternarSelecao,
  onSelecionarTodosVisiveis,
  onToqueLongoSelecao,
  podeMarcarExemplo = false,
  podeAgirNaLinha,
  onMarcarLeitura,
}: Props) {
  const t = useT();
  const localeDaData = useLocaleDeData();
  // #6512: a resposta da lista pode chegar DURANTE a hidratação (instalação
  // nova responde vazio quase imediatamente). O render do cliente então não
  // pode escolher entre esqueleto e lista/vazio lendo o cache: o HTML do
  // servidor saiu com esqueleto, e essa diferença de NÓ vira React #418. Até
  // montar, a lista mostra o mesmo esqueleto do servidor; depois monta e a
  // resposta aparece — o mesmo remédio do #3736 (`useDepoisDeMontar`).
  const montado = useDepoisDeMontar();
  /**
   * As conversas com menção pendente (#2372).
   *
   * Uma assinatura só para a lista inteira (não um hook por linha): a marca
   * nasce do listener de notas do AppShell e vale para todas as linhas. Abrir a
   * conversa é o que a CONSOME — por isso o clique passa por `abrirConversa`.
   */
  const mencionadas = useConversasComMencao();
  const abrirConversa = useCallback(
    (id: string) => {
      desmarcarConversaMencionada(id);
      onSelect(id);
    },
    [onSelect],
  );
  // Só mostra POR ONDE a conversa entrou quando há mais de um número. Com um
  // só, o rótulo seria a mesma palavra em toda linha — ruído que ensina o olho
  // a ignorar a área onde vivem os avisos que importam.
  //
  // `?? []` e não `undefined`: enquanto a lista de canais carrega, o certo é
  // NÃO mostrar. Mostrar e sumir depois é pior que aparecer um instante tarde.
  const canais = useChannelSessions().data ?? [];
  const maisDeUmCanal = canais.length > 1;

  // Fila (G5-03): a lista já vem ordenada por tempo de espera (server), então a
  // posição é o índice na lista visível. Só mostramos posição/espera nessa visão.
  // A Fila deixou de mandar `assigned_to=unassigned` (agora pede `comando`), e
  // sem esta linha a numeração "1º, 2º…" e o tempo de espera sumiriam da única
  // visão em que servem para alguma coisa — sem erro nenhum, só sumiriam.
  const isQueue = ehAFila(filters);
  // Uma leitura por lista, compartilhada por todas as linhas (react-query dedupa
  // com o cabeçalho, que faz a mesma pergunta).
  const automaticoDaOrg = useAutomaticoAtivo();

  /**
   * O "exemplo para a IA" (#3006) mora AQUI, uma vez por lista — e não em cada
   * linha. A mutação é a mesma para todas as linhas, e a linha é renderizada
   * sem `QueryClientProvider` em vários testes do repo: um hook por linha
   * derrubaria todos com "No QueryClient set". Mesma razão do `automaticoDaOrg`
   * logo acima.
   */
  const { alternar: alternarExemplo } = useMarcarComoExemplo();

  // Sem filtro de cliente: TODO filtro é parâmetro do schema e roda no banco.
  // `clientFilter` era o mecanismo que permitia um filtro existir fora do contrato
  // — e foi por ele que "Não lidos" virou ilha, fora da cerca que vigia os demais.
  const daLista = useMemo(
    () => (q.data?.pages.flatMap((p) => p.data) ?? []) as ConversationWithContact[],
    [q.data],
  );
  /**
   * A BUSCA EM DOIS BLOCOS (#6569): primeiro quem casou pelo CONTATO, depois
   * quem casou pelo TEXTO. A rota já exclui do segundo o contato do primeiro; o
   * filtro aqui cobre a corrida entre as duas leituras (uma conversa que trocou
   * de bloco entre uma resposta e outra) para a mesma linha nunca aparecer duas
   * vezes.
   */
  const contatos = useMemo(
    () => (contatosDaBusca?.data?.pages.flatMap((p) => p.data) ?? []) as ConversationWithContact[],
    [contatosDaBusca?.data],
  );
  const mensagens = useMemo(() => {
    if (contatos.length === 0) return daLista;
    const jaNosContatos = new Set(contatos.map((c) => c.id));
    return daLista.filter((c) => !jaNosContatos.has(c.id));
  }, [contatos, daLista]);
  /** O que está na tela, na ordem da tela: navegação, seleção e vazio leem isto. */
  const items = useMemo(() => [...contatos, ...mensagens], [contatos, mensagens]);
  const emBlocos = Boolean(contatosDaBusca);

  // Notify parent of currently-visible IDs (for j/k nav). Must use effect
  // (not render-time call) — invoking onVisibleChange during render triggers
  // setState in InboxLayout from inside ConversationList's render phase,
  // which React 19 forbids.

  /**
   * O badge de atendente só entra quando DISCRIMINA — mesma regra do badge de
   * canal, e pelo mesmo motivo escrito lá: rótulo que se repete em toda linha
   * ensina o olho a ignorar a área onde vivem os avisos que importam.
   *
   * Medido nas abas: "Fila" pede `comando=aguardando` (nenhuma linha tem dono —
   * a régua põe quem tem dono em `humano`), "Minhas" filtra `assigned_to=me`
   * (todas têm o MESMO) e "Automático" pede `comando=automatico` (também sem
   * dono, pela mesma razão). Sobram "Todas" e "Fechadas" — e mesmo nelas, só
   * vale se a página realmente tiver mais de um dono distinto.
   *
   * O `filters.comando` entrou junto com as abas novas: sem ele, a Fila voltaria
   * a repetir o mesmo selo de atendente em cada uma das linhas.
   */
  const mostrarAtendente = useMemo(() => {
    if (filters.assigned_to) return false;
    if (filters.comando && !filters.comando.includes("humano")) return false;
    const donos = new Set(
      items.map((i) => i.assigned_to_user_id).filter((id): id is string => Boolean(id)),
    );
    return donos.size > 1;
  }, [filters.assigned_to, filters.comando, items]);

  /**
   * O ícone de robô, mesma regra dos dois badges acima: só entra quando
   * DISCRIMINA. A aba "Automático" pede `comando=["automatico"]` — toda linha
   * já é robô, e repetir o ícone em cada uma vira ruído. Nas outras abas a
   * lista é mista (ou pode ser), então o ícone segue dizendo algo.
   */
  const mostrarAutomatico =
    !(filters.comando?.length === 1 && filters.comando[0] === "automatico");

  useEffect(() => {
    if (onVisibleChange) onVisibleChange(items.map((i) => i.id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items]);

  // O SKELETON É DA PRIMEIRA CARGA (#2366) — nunca do refetch.
  //
  // `isLoading` só é verdadeiro sem dado nenhum na tela: o refetch em voo
  // mantém a resposta anterior, e a troca de chave (quando o automatico-ativo
  // responde) herda a lista anterior pelo `placeholderData` do hook — só essa
  // troca: aba ou busca nova é outra lista, e volta ao skeleton. `items.length === 0` declara a regra em palavras — o preço de
  // reconstruí-la aqui é o defeito inteiro desta issue.
  //
  // `isPending`, e não `isLoading` (#2365): a consulta SEGURADA da Fila — a que
  // espera o fato org-wide antes de sair, para não pedir a mesma lista duas
  // vezes — está pendente SEM estar buscando, e `isLoading` seria falso ali. A
  // diferença não é cosmética: com `isLoading`, a espera de ~200ms do fato
  // caía no vazio por AUSÊNCIA e a tela dizia "Sem conversas por aqui" — caixa
  // vazia em vez de "está vindo". `isPending` continua falso no refetch (há
  // dado), então a regra do #2366 segue de pé: sem dado é primeira carga.
  if (!montado || ((q.isPending || contatosDaBusca?.isPending) && items.length === 0)) {
    return (
      <div className="space-y-3 p-3">
        {[1, 2, 3, 4, 5].map((i) => (
          <Skeleton key={i} className="h-16 w-full" />
        ))}
      </div>
    );
  }

  // O erro só fala quando NÃO HÁ O QUE PRESERVAR (#2366).
  //
  // Um refetch que falha com a lista na tela deixa a lista onde está: trocar
  // uma tela cheia por "Erro ao carregar conversas" é trocar um problema de
  // rede por uma caixa de entrada vazia — e o `queryFn` do hook já disparou o
  // toast com o motivo cru. Sem dado nenhum (primeira carga), o erro continua
  // sendo tudo o que existe para mostrar, com o botão de tentar de novo.
  //
  // E ele DIZ QUAL FOI (#4508): tempo esgotado, servidor fora, sessão caída e
  // pedido recusado pedem ações diferentes de quem está atendendo. A frase sai
  // de `textoDaFalhaDaLista`, cuja régua é a mesma da retentativa — antes daqui
  // todo mundo caía em "Erro ao carregar conversas", e o operador só descobria
  // que era timeout recarregando a página e perdendo filtro e conversa aberta.
  //
  // `items.length === 0`, e não `q.data === undefined` (#4508, segunda metade):
  // a lista que JÁ tinha respondido vazio e depois tem um refetch que falha
  // chega aqui com `data` definido e zero linhas. Com a condição antiga ela
  // caía no "Sem conversas por aqui" — a tela afirmando ausência de dados
  // quando o que houve foi falha de leitura, que é a confusão que a issue pede
  // para desfazer. Sem linha na tela, o que se sabe é que a leitura falhou.
  if (q.isError && items.length === 0) {
    return (
      <div className="space-y-2 p-4 text-center text-sm text-muted-foreground" role="alert">
        <p className="text-foreground">{textoDaFalhaDaLista(q.error, t)}</p>
        {/* A frase que impede a leitura de "perdi os dados" — o banco continua
            com tudo, é a LEITURA que não voltou. */}
        <p>{t("As conversas continuam salvas. Nada foi perdido.")}</p>
        <Button
          size="sm"
          variant="outline"
          className="mt-2"
          onClick={() => q.refetch()}
        >
          {t("Tentar novamente")}
        </Button>
      </div>
    );
  }

  // Vazio por AUSENCIA: a caixa esta mesmo vazia, e o texto pode prometer que
  // mensagens vao aparecer. Este e o unico caso que ainda sai por `return`
  // precoce, porque aqui nao ha pagina seguinte a alcancar.
  const filtrosAtivos = filtrosAuxiliaresAtivos(filters);
  if (items.length === 0 && filtrosAtivos.length === 0) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <EmptyInbox />
      </div>
    );
  }

  /**
   * Uma linha da lista. Os dois blocos da busca (#6569) desenham pelo MESMO
   * cartão; só a posição na Fila é do bloco de baixo.
   */
  const linha = (c: ConversationWithContact, posicaoNaFila: number | undefined) => {
    const podeAgir = podeAgirNaLinha?.(c.id) ?? true;
    return (
      <ConversationListItem
        conversation={c}
        agora={agora}
        ocultarPrevia={!podeAgir}
        isSelected={c.id === selectedId}
        onSelect={abrirConversa}
        mencionado={mencionadas.has(c.id)}
        termoDaBusca={filters.search ?? ""}
        queuePosition={posicaoNaFila}
        mostrarCanal={maisDeUmCanal}
        mostrarAtendente={mostrarAtendente}
        mostrarAutomatico={mostrarAutomatico}
        automaticoDaOrg={automaticoDaOrg.data}
        selecionado={selecionados?.has(c.id)}
        onAlternarSelecao={podeAgir ? onAlternarSelecao : undefined}
        onAlternarExemplo={podeAgir && podeMarcarExemplo ? alternarExemplo : undefined}
        onMarcarLeitura={podeAgir ? onMarcarLeitura : undefined}
        onToqueLongo={podeAgir ? onToqueLongoSelecao : undefined}
        emModoSelecao={!!selecionados && selecionados.size > 0}
      />
    );
  };

  return (
    <div className="flex h-full flex-col">
      {/*
        A LISTA QUE JÁ CARREGOU NÃO SOME — E NÃO FICA CALADA (#4508).

        Medido na `origin/main` antes deste conserto: lista carregada, o
        refetch falha com a conexão caída e as linhas continuam na tela (certo),
        mas a tela não diz NADA — só o toast que some em 5 s. Quem atende fica
        olhando uma lista que pode estar de minutos atrás sem saber, e a única
        pista é um aviso que já desapareceu. O aviso persistente é o que
        distingue "não consegui atualizar agora, o que está aqui é o último que
        chegou" de "não há conversas": o primeiro some quando a leitura volta, o
        segundo não existe.

        `role="status"` e não `alert` (#2366): `alert` é para o que SUBSTITUI a
        tela; este convive com a lista e não deve ser anunciado como se a tela
        tivesse virado erro. O botão repete a leitura sem recarregar a página —
        filtro, busca e conversa aberta continuam onde estão.
      */}
      {q.isError && items.length > 0 && (
        <div
          data-testid="lista-desatualizada"
          role="status"
          aria-live="polite"
          className="flex shrink-0 flex-col gap-1 border-b border-border/70 bg-surface-elevated px-3 py-2 text-xs text-text-muted"
        >
          <p className="text-foreground">{textoDaFalhaDaLista(q.error, t)}</p>
          <p>{t("Mostrando as conversas que já estavam na tela. Nada foi perdido.")}</p>
          <Button
            size="sm"
            variant="outline"
            className="mt-1 self-start"
            onClick={() => q.refetch()}
          >
            {t("Tentar novamente")}
          </Button>
        </div>
      )}
      {/* A folga do botão flutuante "Nova conversa" (#5465) fica no FIM do
          conteúdo que rola, e não no contêiner da coluna — lá ela virava uma
          faixa fixa em branco acima da barra de baixo (#5583). Os 64px somam
          a área segura do rodapé: o botão já se afasta por
          `env(safe-area-inset-bottom)` e a barra medida por
          `--rodape-ocupado` também a inclui, então sem essa soma o último
          cartão ficava sob o botão em iPhone de tela cheia. */}
      <div
        // `data-selecionando`: com alguma conversa marcada, as caixas de todos
        // os cartões ficam à vista (#5472, "ou no modo seleção").
        data-selecionando={selecionados && selecionados.size > 0 ? "" : undefined}
        className="group/lista flex-1 overflow-y-auto max-md:pb-[calc(4rem_+_env(safe-area-inset-bottom,0px))]"
      >
        {/* Vazio por FILTRO: fica DENTRO do return, nunca como `return` precoce —
            e por isso o bloco do `hasNextPage` abaixo continua sendo alcancado. */}
        {items.length === 0 && filtrosAtivos.length > 0 && (
          <EmptyPorFiltro filtros={filtrosAtivos} onLimpar={onLimparFiltros} />
        )}
        {/* Grupos tem uma regra que o vazio sozinho não conta: conversa de grupo
            só nasce na primeira mensagem recebida depois de o grupo ser ligado em
            Conexões › Grupos (spec: "Só entram os grupos escolhidos. O padrão é
            desligado"). A frase diz a regra, não o diagnóstico: o filtro Grupos
            soma com Fila e Busca, e a lista pode vir vazia com grupos ligados.
            Sem esta linha o operador só ouve "Nenhuma conversa com esses
            filtros" e acha o botão quebrado (issue #2103). */}
        {items.length === 0 && filters.is_group && (
          <p className="px-6 pb-6 text-center text-xs text-text-subtle">
            {t("Só entram na inbox os grupos ligados em Conexões › Grupos, e cada um aparece aqui a partir da primeira mensagem recebida depois de ligar (o histórico anterior não entra).")}
          </p>
        )}
        {/* Cabeça da seleção em lote (#2484, F1): marca de uma vez tudo o que
            está na tela. Some com a lista vazia — oferecer "selecionar todas"
            quando não há nenhuma é botão de mentira. */}
        {onAlternarSelecao && items.length > 0 && (
          <div
            // A linha fixa em cima de toda a lista era o segundo peso de
            // formulário da coluna (#5472). Ela continua no DOM e ocupa o
            // mesmo espaço; só aparece com o ponteiro sobre a lista, com o
            // foco dentro dela ou com uma seleção em curso. O toque em si
            // deixou de revelá-la no CELULAR no #5589: lá quem entra no modo é
            // o toque longo no cartão, e é `data-selecionando` que a traz. O
            // tablet (`md:` para cima, sem hover) segue vendo-a (#5472).
            className="flex items-center gap-2 border-b border-border/70 px-3 py-1.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover/lista:opacity-100 md:pointer-coarse:opacity-100 group-data-[selecionando]/lista:opacity-100"
          >
            <button
              type="button"
              role="checkbox"
              aria-checked={
                selecionados
                  ? items.every((c) => selecionados.has(c.id))
                  : false
              }
              aria-label={t("Selecionar todas as conversas visíveis")}
              title={t("Selecionar todas")}
              data-testid="selecionar-todas-visiveis"
              onClick={onSelecionarTodosVisiveis}
              className="ds-alvo-44-na-selecao flex h-4 w-4 shrink-0 items-center justify-center rounded-sm border border-muted-foreground bg-background transition-colors hover:bg-surface-elevated focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent"
            >
              {selecionados && items.every((c) => selecionados.has(c.id)) && (
                <Check size={12} weight="bold" aria-hidden />
              )}
            </button>
            <span className="text-xs text-text-muted">{t("Selecionar todas")}</span>
          </div>
        )}
        {emBlocos && contatos.length > 0 && (
          <h3 data-testid="busca-bloco-contatos" className={CABECALHO_DO_BLOCO}>
            {t("Contatos")}
          </h3>
        )}
        {contatos.map((c) => (
          <Fragment key={c.id}>{linha(c, undefined)}</Fragment>
        ))}
        {contatosDaBusca?.hasNextPage && (
          <div className="flex justify-center p-3">
            <Button
              size="sm"
              variant="outline"
              onClick={() => contatosDaBusca.fetchNextPage()}
              disabled={contatosDaBusca.isFetchingNextPage}
            >
              {contatosDaBusca.isFetchingNextPage ? t("Carregando…") : t("Carregar mais")}
            </Button>
          </div>
        )}
        {emBlocos && contatos.length > 0 && mensagens.length > 0 && (
          <h3 data-testid="busca-bloco-mensagens" className={CABECALHO_DO_BLOCO}>
            {t("Mensagens")}
          </h3>
        )}
        {mensagens.map((c, i) => {
          /**
           * O SEPARADOR DE DIA (#5589) entra ANTES do primeiro cartão de cada
           * dia — e só abaixo do `md`. O computador já tem a hora na linha e
           * não ganha a faixa: a fatia é do celular, por decisão da issue.
           *
           * O dia é o da MESMA régua que ordena a lista: na Fila, a espera
           * (`awaiting_since`, ordem do handler); nas demais, `last_message_at`.
           * Agrupar a Fila pela última mensagem repetiria "Hoje"/"Ontem"
           * intercalados, porque ela não está ordenada por essa coluna.
           */
          const diaDaOrdem = (x: ConversationWithContact) =>
            isQueue ? esperaDaConversa(x) : x.last_message_at;
          const diaDaLinha = diaDaOrdem(c);
          const anterior = mensagens[i - 1];
          const abreOutroDia = !mesmoDiaDaLista(diaDaLinha, anterior ? diaDaOrdem(anterior) : undefined);
          return (
            <Fragment key={c.id}>
              {abreOutroDia && (
                <div
                  data-testid={`separador-de-dia-${c.id}`}
                  className="sticky top-0 z-10 bg-surface/95 px-4 py-1 text-xs font-medium text-text-muted md:hidden"
                >
                  {rotuloDoDiaDaLista(diaDaLinha, localeDaData, undefined, t)}
                </div>
              )}
              {/* Na ordem "Mais recentes" o índice não é a posição na fila: o
                  número "1º" diria que quem acabou de chegar é o próximo a ser atendido. */}
              {linha(c, isQueue && filters.ordem_fila !== "recentes" ? i + 1 : undefined)}
            </Fragment>
          );
        })}
        {q.hasNextPage && (
          <div className="flex justify-center p-3">
            <Button
              size="sm"
              variant="outline"
              onClick={() => q.fetchNextPage()}
              disabled={q.isFetchingNextPage}
            >
              {q.isFetchingNextPage ? t("Carregando…") : t("Carregar mais")}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
