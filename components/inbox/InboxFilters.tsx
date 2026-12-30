"use client";
import { useT } from "@/hooks/i18n/useT";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import {
  CaretDown,
  CaretLeft,
  CaretRight,
  DotsThree,
  Funnel,
  MagnifyingGlass,
  SlidersHorizontal,
  X,
} from "@/lib/ui/icons";
import { VagaDoAssistente } from "@/components/assistente-gerencial/VagaDoAssistente";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ChipDeEtiqueta } from "@/components/tags/ChipDeEtiqueta";
import { PontoDaEtiqueta } from "@/components/tags/PontoDaEtiqueta";
import { PontoDoCanal } from "@/components/channels/RotuloDoCanal";
import { channelLabel, useChannelSessions } from "@/hooks/channels/useChannelSessions";
import {
  type ModoDeEtiqueta,
  marcadoresEscolhidos,
} from "@/lib/inbox/marcador-da-conversa";
import { termoSemAcento } from "@/lib/inbox/termo-de-busca";
import { useAuth } from "@/hooks/auth/AuthProvider";
import { useContactTagVocabulary } from "@/hooks/contacts/useContactTagVocabulary";
import { useConversationTagVocabulary } from "@/hooks/inbox/useConversationTags";
import { useMinhasNaoLidas } from "@/hooks/inbox/useMinhasNaoLidas";
import { useConversationCounts } from "@/hooks/inbox/useConversationCounts";
import { useDepoisDeMontar } from "@/hooks/ui/useDepoisDeMontar";
import { roleAtLeast, type Role, type VisibilityMode } from "@/lib/auth/types";
import { SeletorDeAtendente } from "@/components/inbox/SeletorDeAtendente";
import { DialogoDasAbas } from "@/components/inbox/DialogoDasAbas";
import type { Sector } from "@/hooks/team/useSectors";
import { abasPadrao, faixaDaPessoa, type AbaDaPessoa } from "@/lib/inbox/abas-da-inbox";

export type InboxTab =
  | "unassigned"
  | "mine"
  | "all"
  | "closed"
  | "archived"
  | "ai"
  /**
   * A aba "Pessoal" (#4434): o fora-da-operação que continua alcançável para
   * quem marcou o contato. Não é trabalho, e por isso fecha a faixa.
   */
  | "pessoal";

/**
 * A faixa na ORDEM DO TRABALHO (#2498): primeiro o que o robô conduz, depois o
 * que espera gente, depois o histórico. Antes "Automático" fechava a faixa,
 * depois de dois passados — o valor que o operador mais olha era o último.
 *
 * Só a ordem mudou: mesmos `value`, mesmos rótulos, mesmas permissões
 * (`visibleInboxTabs` filtra sem reordenar) e mesmas contagens (`countFor` lê
 * por chave, e a chave não acompanha a posição). `moveTab` anda pelo MESMO
 * array, então as setas continuam vizinha a vizinha.
 */
const INBOX_TABS: { value: InboxTab; label: string }[] = [
  // "Automático", não "IA": a palavra deste ator já é contrato em quatro arquivos
  // e no dicionário, e `handoff-por-orcamento.test.ts` usa literalmente "Voltar
  // para a IA" como a sabotagem que deve reprovar. O rótulo não mudou quando o
  // significado mudou (deixou de filtrar `ai_handling` e passou a perguntar a
  // régua do motor) — e a posição sim: ela era a última fora do padrão.
  { value: "ai", label: "Automático" },
  { value: "unassigned", label: "Fila" },
  { value: "mine", label: "Minhas" },
  { value: "all", label: "Todas" },
  { value: "closed", label: "Fechadas" },
  // "Arquivadas" fica ao lado de "Fechadas" porque as duas são passado — e
  // separada dela porque são passados diferentes (#923): fechada é atendimento
  // encerrado, arquivada é o que saiu da fila de trabalho sem ser destruído.
  { value: "archived", label: "Arquivadas" },
  // PESSOAL (#4434): o fora-da-operação que continua alcançável. Fecha a faixa de
  // propósito — é o único lugar da tela que não é trabalho, e o operador
  // atravessa as abas de atendimento para chegar nele.
  { value: "pessoal", label: "Pessoal" },
];

/**
 * Visões visíveis por papel + escopo (G4-02, acceptance 1). 'Todas' fica oculta
 * para `agent` quando visibility_mode ≠ 'all'; viewer/manager/admin sempre veem.
 * É apenas cosmético — a RLS (G4-01) é quem garante o escopo mesmo via ?filter=all.
 */
export function visibleInboxTabs(role: Role, mode: VisibilityMode | undefined): InboxTab[] {
  // `own_and_sector` (#4022): a conversa do colega do setor não está na Fila nem
  // em Minhas — sem a aba Todas ela não aparece em lugar nenhum da tela.
  const hideAll = role === "agent" && mode !== "all" && mode !== "own_and_sector";
  // A aba "Pessoal" (#4434) segue a MESMA régua da rota que marca e desmarca:
  // `manager`+ (`requireRole("manager")`). Para quem não pode marcar, ela seria
  // uma porta para um conjunto que ele nunca preenche.
  //
  // ⚠️ Visibilidade de ABA não é permissão: o `admin` vê a aba e, dentro dela,
  // só o próprio pessoal. Quem decide o que aparece é o dono da marca, no
  // servidor — esta linha é cosmética, como a de "Todas".
  const hidePessoal = !roleAtLeast(role, "manager");
  return INBOX_TABS.filter(
    (t) => !(t.value === "all" && hideAll) && !(t.value === "pessoal" && hidePessoal),
  ).map((t) => t.value);
}

export interface InboxFiltersValue {
  tab: InboxTab;
  search: string;
  onlyUnread: boolean;
  channel_session_id?: string;
  /**
   * A etiqueta escolhida, ou VÁRIAS (#1274).
   *
   * `string` continua aceito e continua significando a MESMA coisa: é o que o
   * `InboxLayout`, o deep-link e qualquer chamada antiga produzem. Uma etiqueta
   * só nunca tem dois sentidos, porque o caminho singular da régua
   * (`aplicarMarcador`) é o mesmo de antes — byte a byte.
   */
  tag?: string | readonly string[];
  /** E ou OU entre as etiquetas escolhidas (#1274). `e` é o padrão. */
  tagMode?: ModoDeEtiqueta;
  /** A aba "Grupos" (Task 10): manda `is_group=true` na listagem. */
  onlyGroups?: boolean;
  /**
   * Só as conversas deste atendente (id do usuário). Filtro de GERENTE para cima;
   * ausente = todas. A aba Minhas já é "as minhas", então ali ele não vale.
   */
  assigned_to?: string;
  /**
   * A FILA escolhida (#3876): id do setor. Ausente = todas as filas. É o mesmo
   * valor que vai para a lista (`sector_id` no GET) e para as contagens — um
   * seletor que muda a tela sem mudar a lista seria pior que seletor nenhum.
   */
  sector_id?: string;
}

/**
 * O QUE FICA NA LINHA DO CELULAR E O QUE VAI PARA A GAVETA (#5465).
 *
 * A faixa de sete abas existe para o computador, onde a coluna tem 240–520px e
 * o `flex-wrap` do #2745 resolve. No celular ela gastava DUAS linhas antes da
 * primeira conversa, com contadores soltos ao lado do rótulo. A decisão de
 * produto (comentário do mantenedor na issue) é: quatro abas de TRABALHO na
 * linha — todas visíveis em 360px, colunas iguais, sem rolagem horizontal — e
 * as de histórico no seletor de situação, com contador.
 *
 * A ordem de `ABAS_DE_TRABALHO` é a de `INBOX_TABS`, e a função PRESERVA a
 * ordem que recebe: a faixa personalizada (#3313) continua mandando.
 *
 * A linha nunca nasce vazia: numa instalação em que quase tudo foi ocultado,
 * ela mostra as primeiras que sobraram em vez de um vazio sem saída.
 */
const ABAS_DE_TRABALHO: InboxTab[] = ["ai", "unassigned", "mine", "all"];

export function abasDoCelular(tabs: InboxTab[]): { linha: InboxTab[]; gaveta: InboxTab[] } {
  const linha = tabs.filter((tab) => ABAS_DE_TRABALHO.includes(tab));
  const gaveta = tabs.filter((tab) => !ABAS_DE_TRABALHO.includes(tab));
  if (linha.length >= 2) return { linha, gaveta };
  return { linha: tabs.slice(0, Math.min(4, tabs.length)), gaveta: tabs.slice(4) };
}

/**
 * QUANTOS FILTROS ESTÃO LIGADOS — o número do botão "Filtros" no celular.
 *
 * A busca NÃO entra: ela tem campo próprio na mesma linha e já se vê sozinha. O
 * que conta é o que ficou escondido na gaveta (não lidos, grupos, número, fila,
 * etiquetas, atendente) — sem este número, o botão seria uma porta cega e o
 * operador jurava que a lista estava vazia por defeito.
 *
 * A aba NÃO entra: ela é a linha de cima, sempre à vista.
 */
export function contarFiltrosAtivos(value: InboxFiltersValue): number {
  const etiquetas = Array.isArray(value.tag) ? value.tag.length : value.tag ? 1 : 0;
  return [
    value.onlyUnread,
    value.onlyGroups,
    value.channel_session_id != null,
    value.sector_id != null,
    etiquetas > 0,
    value.assigned_to != null,
  ].filter(Boolean).length;
}

/**
 * Uma linha do painel de filtros: rótulo e controle nas duas colunas da grade
 * de fora (`subgrid`, para os rótulos alinharem). Some quando o controle não
 * desenha nada — o `SeletorDeAtendente` devolve `null` sem provedor de consultas,
 * e um rótulo sem controle ao lado parece defeito.
 */
const LINHA_DO_PAINEL = "col-span-2 grid grid-cols-subgrid items-center has-[>div:empty]:hidden";

/**
 * Quantos filtros moram DENTRO do painel do computador — tudo o que
 * `contarFiltrosAtivos` conta, menos «Não lidos», que fica à vista ao lado do
 * botão «Filtros» e por isso não precisa do número para ser lembrado.
 */
export function contarFiltrosDoPainel(value: InboxFiltersValue): number {
  return contarFiltrosAtivos(value) - (value.onlyUnread ? 1 : 0);
}

/**
 * O que «Limpar estes filtros» desfaz: só o painel. Busca, aba e «Não lidos»
 * ficam. O nome é outro que o «Limpar filtros» da lista vazia de propósito: o
 * de lá limpa TUDO, e com os dois na tela o mesmo nome prometeria o mesmo.
 */
export function semFiltrosDoPainel(value: InboxFiltersValue): InboxFiltersValue {
  return {
    ...value,
    onlyGroups: false,
    channel_session_id: undefined,
    sector_id: undefined,
    tag: undefined,
    tagMode: undefined,
    assigned_to: undefined,
  };
}

/**
 * O conteúdo de UMA opção do seletor de fila (#3876): o ponto da cor, o nome e
 * quantas conversas esperam ali.
 *
 * Exportado porque é a única parte da opção com informação a medir — o
 * `SelectContent` do Radix só existe no portal DEPOIS do clique, e um teste que
 * dependesse de abrir o menu mediria o Radix, não a cor da fila. Sem cor
 * declarada (migration 9084), o ponto não é desenhado: um cinza fixo ao lado de
 * toda fila transformaria "não escolhi cor" em "escolhi cinza".
 */
export function OpcaoDaFila({
  fila,
  esperando,
}: {
  fila: Pick<Sector, "id" | "name" | "color">;
  esperando?: number;
}) {
  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      {fila.color != null && (
        <span
          aria-hidden
          data-cor-da-fila={fila.id}
          className="inline-block size-2 shrink-0 rounded-full"
          style={{ backgroundColor: fila.color }}
        />
      )}
      <span className="truncate">{fila.name}</span>
      {/* O número é o trabalho que ESPERA naquela fila — o mesmo predicado da
          aba Fila (`por_fila` na rota counts). Zero não é desenhado: um "0" ao
          lado de toda fila vazia é ruído. */}
      {typeof esperando === "number" && esperando > 0 && (
        <span className="tabular-nums text-text-subtle">{esperando}</span>
      )}
    </span>
  );
}

/**
 * Trocar de aba, por QUALQUER caminho (clique na aba ou setas de "Aba anterior"/
 * "Próxima aba"). Minhas já é "só as minhas": um atendente escolhido antes não
 * vale ali, e seguir com ele deixaria as outras abas contando o atendente com o
 * seletor escondido.
 */
export function comAba(value: InboxFiltersValue, tab: InboxTab): InboxFiltersValue {
  return { ...value, tab, ...(tab === "mine" ? { assigned_to: undefined } : {}) };
}

/** Os três estados do vocabulário de etiqueta (#1336) — ver `estadoDoVocabulario`. */
type EstadoDoVocabularioDeTag = "carregando" | "vazio" | "com-itens";

interface Props {
  value: InboxFiltersValue;
  onChange: (next: InboxFiltersValue) => void;
  /**
   * As filas da organização, JÁ filtradas pelo módulo (#3876).
   *
   * Vêm de fora, e não de um `useSectors` aqui dentro, por duas razões: a barra
   * de filtros é montada em 16 arquivos de teste que não têm `QueryClient`
   * (ela nunca consultou o servidor — as contagens chegam por hook dublado), e
   * quem sabe se Setores está ligado é a página, que já tem o `activeOrg` e o
   * provider. Ausente = organização sem Setores: o seletor não existe.
   */
  filas?: Pick<Sector, "id" | "name" | "color">[];
  /**
   * As abas DESTA PESSOA (#3313): a ordem da faixa e quais ficam no menu "Mais".
   *
   * Vêm do SERVIDOR (`app/app/inbox/page.tsx` -> `carregarAbasDaInbox`), pela
   * mesma razão da lateral (#3008): a preferência mora no metadata da pessoa, e
   * a faixa não pode nascer na ordem padrão e "pular" para a dela depois da
   * hidratação. Ausente (os testes que montam a barra, ou quem nunca escolheu)
   * = o padrão, que é a faixa de hoje.
   */
  abasIniciais?: AbaDaPessoa[];
  /**
   * Uma ação que mora NA LINHA DA BUSCA no computador (auditoria de design,
   * G1): «Iniciar conversa» deixou de ter faixa própria acima dos filtros — a
   * coluna de 272 px gastava 44 px de topo num comando de uma vez por sessão.
   *
   * Vem de quem monta (`InboxLayout.tsx`), e não daqui, porque o componente
   * continua sem saber de permissão nem de rota: isto é só um lugar na linha.
   */
  acaoDaBusca?: ReactNode;
  /**
   * A ordem da lista, à DIREITA da linha de «Filtros» (hoje só a aba Fila tem
   * ordem a escolher). Vem de quem monta pela mesma razão de `acaoDaBusca`: a
   * preferência é do layout; aqui é só o lugar na linha.
   */
  ordenacao?: ReactNode;
}

export function InboxFilters({
  value,
  onChange,
  filas: filasDaOrganizacao,
  abasIniciais,
  acaoDaBusca,
  ordenacao,
}: Props) {
  const t = useT();
  const [abasDaPessoa, setAbasDaPessoa] = useState<AbaDaPessoa[]>(() => abasIniciais ?? abasPadrao());
  const [organizandoAbas, setOrganizandoAbas] = useState(false);
  const [searchInput, setSearchInput] = useState(value.search);
  /**
   * A GAVETA DE FILTROS DO CELULAR (#5465).
   *
   * O topo gastava quatro faixas antes da primeira conversa: busca com "Não
   * lidos" e "Grupos" na mesma linha, número, etiqueta e atendente na segunda,
   * fila na terceira e as abas em duas linhas. Aqui a busca fica sozinha com um
   * botão que abre a gaveta; os controles são os MESMOS (mesmo `value`, mesmo
   * `onChange`) — só mudam de lugar abaixo do `md`.
   *
   * O estado é de TELA e nasce fechado: abrir a Inbox no telefone tem de mostrar
   * conversa, não formulário.
   */
  const [filtrosAbertos, setFiltrosAbertos] = useState(false);
  const filtrosAtivos = contarFiltrosAtivos(value);
  /**
   * O PAINEL DE FILTROS DO COMPUTADOR — trocou a fila única que rolava por
   * dentro com a barra escondida: na coluna de 272 px o último seletor ficava
   * cortado e não havia como alcançá-lo sem saber que a fila rolava.
   *
   * Fechado, mostra só «Filtros · N» e «Não lidos»; aberto, cada filtro numa
   * linha com rótulo e a largura toda. ABRE quando a contagem do painel sai
   * de zero — no primeiro render (tag da URL) ou depois dele: os filtros
   * lembrados chegam num efeito do `InboxLayout`, um render DEPOIS da montagem,
   * e um `useState(() => …)` sozinho os perdia («Filtros · 1» com o painel
   * fechado). Só a passagem de 0 para mais abre: com filtro ligado e o painel
   * fechado pela pessoa, nada o reabre.
   *
   * Fechado ele continua montado (`hidden`), e não desmontado: o menu de
   * etiqueta guarda estado próprio (busca, aberto) que não pode sumir.
   */
  const filtrosDoPainel = contarFiltrosDoPainel(value);
  const [painelAberto, setPainelAberto] = useState(() => filtrosDoPainel > 0);
  // Estado derivado no render (o padrão do React para "reagir a uma prop"),
  // e não `useEffect`: sem um render a mais com o painel fechado.
  const [contagemVista, setContagemVista] = useState(filtrosDoPainel);
  if (contagemVista !== filtrosDoPainel) {
    setContagemVista(filtrosDoPainel);
    if (contagemVista === 0 && filtrosDoPainel > 0) setPainelAberto(true);
  }
  const idDoPainel = useId();
  const tabsListRef = useRef<HTMLDivElement>(null);
  const [moreTabs, setMoreTabs] = useState({ left: false, right: false });
  const updateMoreTabs = useCallback(() => {
    const list = tabsListRef.current;
    if (!list) return;
    const maxScroll = Math.max(0, list.scrollWidth - list.clientWidth);
    const next = { left: list.scrollLeft > 1, right: list.scrollLeft < maxScroll - 1 };
    setMoreTabs((previous) =>
      previous.left === next.left && previous.right === next.right ? previous : next,
    );
  }, []);
  useEffect(() => {
    const list = tabsListRef.current;
    if (!list) return;
    const centerSelectedTab = () => {
      // Deixar a aba só na borda esconde as vizinhas. Centralizar mostra o
      // contexto dos dois lados, salvo nas extremidades naturais da faixa.
      const selected = list.querySelector<HTMLElement>('[role="tab"][data-state="active"]');
      if (selected) {
        const selectedCenter =
          selected.getBoundingClientRect().left - list.getBoundingClientRect().left +
          list.scrollLeft + selected.offsetWidth / 2;
        const maxScroll = Math.max(0, list.scrollWidth - list.clientWidth);
        list.scrollLeft = Math.max(0, Math.min(maxScroll, selectedCenter - list.clientWidth / 2));
      }
      updateMoreTabs();
    };
    centerSelectedTab();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(centerSelectedTab);
    observer.observe(list);
    list.querySelectorAll<HTMLElement>('[role="tab"]').forEach((tab) => observer.observe(tab));
    return () => observer.disconnect();
  }, [value.tab, updateMoreTabs]);
  /**
   * O campo escuta o valor de FORA — e só ele.
   *
   * O estado do campo é próprio porque o debounce mora nele. O preço era não
   * saber quando o filtro morria por outro caminho: "Limpar filtros" zerava a
   * busca aplicada e deixava o termo escrito na tela, mostrando uma busca que
   * não valia mais — a mesma mentira de tela que esta entrega existe para matar.
   *
   * A ref guarda o que ESTE campo propagou. Valor de fora diferente dela = a
   * mudança veio de outro lugar, e o campo adota. Igual = foi o próprio campo, e
   * adotar atropelaria quem continuou digitando.
   *
   * ⚠️ O QUE O TESTE ALCANÇA, E O QUE NÃO. Tirar este efeito reprova o primeiro
   * caso de `tests/unit/limpar-filtros-limpa-o-campo.test.tsx` — medido. Já a
   * marca lá embaixo, no timer, NÃO é alcançada por teste determinístico: ela
   * defende a corrida entre o timer disparar e este efeito rodar, e nessa fresta
   * o teste nunca consegue digitar. Medido também: sabotá-la deixa os dois casos
   * verdes. Está escrito aqui em vez de fingir cobertura que não existe.
   */
  const propagado = useRef(value.search);
  useEffect(() => {
    if (value.search !== propagado.current) {
      propagado.current = value.search;
      setSearchInput(value.search);
    }
  }, [value.search]);
  const { data: channels } = useChannelSessions({ refetchInterval: 30_000 });
  const { activeOrg } = useAuth();
  /**
   * As opções são a UNIÃO das duas caixas — as mesmas que o filtro consulta
   * (`conversations.tags` ou `contacts.tags`, no handler da lista).
   *
   * Vinham só do vocabulário de CONVERSA: o marcador escrito no contato nem
   * aparecia para ser escolhido. Quem oferece e quem filtra lendo fontes
   * diferentes é o defeito espelhado — ou a opção existe e devolve vazio, ou o
   * marcador que funciona nunca é oferecido.
   */
  const orgId = activeOrg?.orgId ?? null;
  const { data: tagsDeConversa } = useConversationTagVocabulary(orgId);
  const { data: tagsDeContato } = useContactTagVocabulary(orgId);
  const tagVocabulary = useMemo(
    () =>
      tagsDeConversa == null && tagsDeContato == null
        ? undefined
        : [...new Set([...(tagsDeConversa ?? []), ...(tagsDeContato ?? [])])].sort((a, b) =>
            a.localeCompare(b),
          ),
    [tagsDeConversa, tagsDeContato],
  );
  // A lista de etiquetas escolhida, normalizada pelo MESMO caminho do servidor
  // (`marcadoresEscolhidos`): sem vazio, sem repetido, com a ordem da primeira
  // aparição. Duas fontes de verdade para "quantas etiquetas estão escolhidas"
  // fariam a tela mostrar um filtro e a lista aplicar outro.
  const etiquetas = useMemo(
    () => marcadoresEscolhidos(typeof value.tag === "string" ? [value.tag] : (value.tag ?? [])),
    [value.tag],
  );
  // Os MESMOS filtros que a lista aplicou. Badge que conta o que a aba não mostra
  // manda o atendente procurar trabalho que não existe — a regra já estava escrita
  // na rota; faltava alcançar os filtros ao lado da aba.
  // #3736 — o badge de contagem NÃO entra no HTML do servidor nem no primeiro
  // render da hidratação: a contagem chega por react-query e, quando a resposta
  // chegava no meio da hidratação, o `<span>` aparecia num render que o React
  // comparava com um HTML sem ele (React #418, `isText=false`). `depoisDeMontar`
  // é `false` no servidor E no snapshot de servidor do cliente, então o primeiro
  // render do cliente é idêntico ao HTML por construção; o badge entra na
  // re-renderização seguinte. Ver `hooks/ui/useDepoisDeMontar.ts`.
  const depoisDeMontar = useDepoisDeMontar();
  const { data: counts } = useConversationCounts(activeOrg?.orgId ?? null, {
    assigned_to: value.assigned_to,
    unread: value.onlyUnread,
    tag: etiquetas,
    tagMode: value.tagMode,
    channel_session_id: value.channel_session_id,
    sector_id: value.sector_id,
  });
  const { data: minhasNaoLidas = 0 } = useMinhasNaoLidas(activeOrg?.orgId ?? null, {
    unread: value.onlyUnread,
    tag: etiquetas,
    tagMode: value.tagMode,
    channel_session_id: value.channel_session_id,
    sector_id: value.sector_id,
  });

  /**
   * A FILA (#3876) — o seletor que faltava.
   *
   * Setores é MÓDULO OPCIONAL da instalação (doc 213), desligado por padrão: com
   * ele fora, `useSectors` nem pergunta (a rota daria 404) e o seletor não
   * existe. Sem fila criada é a mesma coisa — um controle que abre uma lista
   * vazia é ruído na coluna de 280 px.
   *
   * A COR vem da fila (migration 9084) e o NÚMERO, de `por_fila`: quantas
   * conversas esperam gente naquela fila, com o mesmo predicado da aba Fila.
   * Nome + ponto + contagem é a mesma gramática do seletor de etiqueta logo
   * abaixo — quem já aprendeu um leu o outro sem explicação.
   */
  const filas = filasDaOrganizacao ?? [];
  const filaForaDaLista =
    value.sector_id != null && filas.length > 0 && !filas.some((f) => f.id === value.sector_id);
  const mostrarSeletorDeFila = filas.length > 0 || filaForaDaLista;

  // Filtro por ATENDENTE: só para gerente ou acima (a lista de quem atende é da
  // gestão; o atendente comum continua vendo só o escopo dele, que a RLS impõe).
  const podeFiltrarPorAtendente = roleAtLeast(activeOrg?.role, "manager");
  const mostrarSeletorDeAtendente = podeFiltrarPorAtendente && value.tab !== "mine";

  // O que o PAPEL permite (`visibleInboxTabs`), e só depois a preferência da
  // pessoa: ela ordena e oculta dentro disso, nunca devolve uma aba que o papel
  // tirou (#3313).
  const permitidas = activeOrg
    ? visibleInboxTabs(activeOrg.role, activeOrg.visibility_mode)
    : INBOX_TABS.map((t) => t.value);
  const { faixa: tabs, ocultas } = faixaDaPessoa(permitidas, abasDaPessoa);
  /**
   * A LINHA DE ABAS DO CELULAR (#5465): quatro de trabalho, o resto na gaveta
   * de situação. A separação mora em `abasDoCelular` — função pura, prendida
   * por teste, para a tela não ser a única prova de uma decisão de produto.
   */
  const { gaveta: abasDaGaveta } = abasDoCelular(tabs);
  const rotuloDaAba = (tab: InboxTab) => t(INBOX_TABS.find((x) => x.value === tab)!.label);
  // A aba aberta pode ser uma das ocultas (o padrão "Fila", um `?filter=` de
  // link, ou a escolhida no menu). Ela aparece no botão do menu, marcada como a
  // aba ativa: a pessoa sempre vê onde está.
  const ativaOculta = ocultas.includes(value.tab);
  /**
   * A aba aberta está FORA da linha do celular (Fechadas, Arquivadas,
   * Pessoal)? Então o botão de situação mostra o nome dela (#5465): sem isso,
   * quem entra por `?filter=closed` no telefone via uma linha de quatro abas
   * nenhuma marcada e nenhuma pista de onde está.
   */
  const ativaNaGaveta = abasDaGaveta.includes(value.tab);
  /** Fora da linha do celular por qualquer porta: histórico OU aba oculta. */
  const ativaForaDaLinha = ativaNaGaveta || ativaOculta;
  const moveTab = (direction: -1 | 1) => {
    const next = tabs[tabs.indexOf(value.tab) + direction];
    if (next) onChange(comAba(value, next));
  };
  /**
   * As abas cujo número PAROU no teto de cem linhas (#4451).
   *
   * "Fechadas" e "Arquivadas" são as pastas do histórico — o conjunto que cresce
   * sem limite com a idade da instalação. A rota conta ATÉ cem linhas e para:
   * abaixo do teto o número é EXATO (a pasta vazia mostra zero, e o badge some);
   * no teto ele é "pelo menos cem", e o "+" é o que separa um badge honesto de
   * um número que se apresenta como total sem ser. O `title` explica o corte.
   */
  const contagensTruncadas = counts?.truncadas ?? [];
  const countFor: Partial<Record<InboxTab, number>> = {
    // `fila` é o nome novo; `unassigned` é o alias que a rota versionada mantém.
    // O `??` cobre a janela em que a página ainda lê um cache de react-query
    // gravado antes do deploy — sem ele o badge sumiria por alguns segundos.
    unassigned: counts?.fila ?? counts?.unassigned,
    // A aba do automático ganhou contador junto com o significado: ela deixou de
    // filtrar `ai_handling` (2 conversas) e passou a mostrar o que o robô conduz
    // (47, na instalação onde isto foi medido). Um número que existe na API e não
    // aparece na tela é trabalho feito que ninguém vê.
    ai: counts?.automatico,
    mine: counts?.mine,
    all: counts?.all,
    closed: counts?.closed,
    archived: counts?.archived,
    // A aba "Pessoal" (#4434): badge que conta o que a aba lista — o pessoal
    // DESTE usuário. Opcional na resposta por causa de cache antigo (ver
    // `ConversationCounts`), então `undefined` some, não vira zero.
    pessoal: counts?.pessoal,
  };
  // O NOME do botão do menu das abas, para o leitor de tela. Sem ocultas, é a
  // porta do diálogo; com ocultas, "Mais abas" — no celular a barra de baixo já
  // tem um "Mais" (a navegação), e dois controles com o mesmo nome na mesma tela
  // é defeito. Com a aba aberta oculta, o nome dela, o contador e o "Mais abas":
  // explícito, porque o nome calculado do conteúdo cola o rótulo no contador
  // ("Arquivadas1"). O contador segue a mesma regra do visível (só depois de
  // montar), para servidor e cliente não divergirem na hidratação.
  const contadorDaAtiva = countFor[value.tab];
  const nomeDoMenuDasAbas =
    ocultas.length === 0
      ? t("Personalizar abas")
      : ativaOculta
        ? [
            rotuloDaAba(value.tab),
            depoisDeMontar && typeof contadorDaAtiva === "number" && contadorDaAtiva > 0
              ? String(contadorDaAtiva)
              : null,
          ]
            .filter(Boolean)
            .join(" ") + ` · ${t("Mais abas")}`
        : t("Mais abas");
  // Filtrar por um número que saiu da lista (o operador acabou de excluir o
  // canal) deixa o inbox mostrando um subconjunto — às vezes vazio — sem nada na
  // tela dizendo que há filtro. O número some do dropdown junto com o canal, e o
  // alternador inteiro sumiria com ele se sobrasse menos de dois.
  const filtroForaDaLista =
    value.channel_session_id != null &&
    channels != null &&
    !channels.some((c) => c.id === value.channel_session_id);
  // Alternador só aparece com 2+ números — com um só não há o que alternar.
  // O shell busca a mesma lista antes de o Inbox hidratar; `useChannelSessions`
  // só a entrega depois de montar (`useConsultaDepoisDeMontar`), senão o seletor
  // nasceria num render comparado com um HTML sem ele (React #418).
  const showChannelSwitch = (channels?.length ?? 0) >= 2 || filtroForaDaLista;
  /**
   * O SELETOR NÃO PODE SUMIR DEBAIXO DO MENU ABERTO — NEM COM O FILTRO
   * APLICADO (#1336).
   *
   * A condicional abaixo decide a EXISTÊNCIA do controle, e ela lia duas
   * queries em voo como um booleano só: "tenho vocabulário?". `undefined`
   * (ainda não sei) e `[]` (sei: esta organização não tem etiqueta) caíam no
   * mesmo lado, e os dois lados estavam errados:
   *
   *   - um render em que o vocabulário voltasse a indefinido DESMONTAVA o
   *     controle, e o menu recém-aberto fechava sozinho;
   *   - na PRIMEIRA renderização com filtro vindo da URL (`?tag=`, o deep-link
   *     do relatório Por etiqueta, `components/inbox/InboxLayout.tsx:311`) não
   *     havia vocabulário lembrado nenhum: o seletor não nascia, e a lista
   *     ficava num subconjunto — às vezes vazio — sem nada na tela para desfazer.
   *
   * Por isso o vocabulário passa a ter TRÊS estados, e é `estadoDoVocabulario`
   * quem decide a visibilidade do gatilho:
   *
   *   (a) `carregando` — org nula ou consultas em voo. O gatilho FICA e o menu
   *       diz que está carregando. Nascer desde o primeiro render é o que
   *       impede a piscada: o controle não aparece quando o dado chega, ele já
   *       estava lá.
   *   (b) `vazio` — sei que a organização não tem etiqueta. Sem filtro,
   *       continua sem seletor (nada de controle morto); COM filtro, o gatilho
   *       fica, porque é a única válvula para desfazer.
   *   (c) `com-itens` — o seletor de sempre.
   *
   * O último vocabulário NÃO-VAZIO conhecido continua segurando o controle
   * quando o de agora oscila — o quadro faz o mesmo por outro caminho, mantendo
   * o gatilho montado e só o desligando (`components/kanban/FilterBar.tsx`).
   * Com o menu ABERTO a condição também não pode virar falsa: destruir o
   * popover debaixo do dedo é o defeito original, e `menuDeEtiquetaAberto`
   * impede a desmontagem. Ele não força abertura nenhuma — só não destrói o que
   * já está aberto.
   *
   * Medido em `tests/unit/inbox-filtro-de-tag-tres-estados.test.tsx` e
   * `tests/unit/inbox-filtro-de-tag-nao-desmonta.test.tsx`.
   */
  const [ultimoVocabulario, setUltimoVocabulario] = useState<string[]>([]);
  if (tagVocabulary != null && tagVocabulary.length > 0 && tagVocabulary !== ultimoVocabulario) {
    // Ajuste de estado DURANTE a renderização (o padrão que a documentação do
    // React chama de "adjusting state when props change"): o React reinicia o
    // render deste componente com o valor novo antes de pintar, então o seletor
    // nunca chega à tela com o vocabulário velho. Efeito aqui não serviria —
    // ele roda DEPOIS da pintura, e a janela de um frame é exatamente a que
    // desmonta o controle.
    setUltimoVocabulario(tagVocabulary);
  }
  const vocabularioDoSeletor =
    tagVocabulary != null && tagVocabulary.length > 0 ? tagVocabulary : ultimoVocabulario;
  /**
   * OS TRÊS ESTADOS (a/b/c), num lugar só.
   *
   * `vocabularioDoSeletor` já inclui a lembrança do último não-vazio, então
   * "tenho itens" cobre tanto o vocabulário de agora quanto o que esta tela já
   * conheceu. A ordem importa: `vazio` só é dito quando o vocabulário FOI
   * conhecido e é vazio (`tagVocabulary` é `[]`, não `undefined`); `undefined`
   * é sempre `carregando` — "ainda não sei" —, e essa é a distinção que faltava.
   */
  const estadoDoVocabulario: EstadoDoVocabularioDeTag =
    vocabularioDoSeletor.length > 0 ? "com-itens" : tagVocabulary != null ? "vazio" : "carregando";
  /**
   * A ETIQUETA APLICADA NUNCA DEPENDE DE O VOCABULÁRIO SER CONHECIDO.
   *
   * O filtro órfão já era validado sobre a LISTA (#1274), mas só quando o
   * vocabulário era "conhecido" — e no estado (a) ele não é, então a válvula
   * morria junto com o seletor. Aqui a pergunta é só "esta etiqueta está na
   * lista que eu tenho?": se não está, entra como opção e pode ser desmarcada.
   * Em (a) a lista é vazia, então TODA etiqueta aplicada entra — que é
   * exatamente o que se precisa para desfazer um filtro que chegou pela URL.
   *
   * ⚠️ `filter` devolve SEMPRE lista (o `&&` de antes devolvia `false |
   * string[]`, e o resto do componente só precisa do comprimento).
   */
  const etiquetasForaDoVocabulario = etiquetas.filter((tag) => !vocabularioDoSeletor.includes(tag));
  const [menuDeEtiquetaAberto, setMenuDeEtiquetaAberto] = useState(false);
  const mostrarSeletorDeTag =
    estadoDoVocabulario !== "vazio" || etiquetas.length > 0 || menuDeEtiquetaAberto;
  // O menu não fecha a cada clique: quem escolhe duas etiquetas não pode ter de
  // reabrir o menu entre a primeira e a segunda, e o `DropdownMenuCheckboxItem`
  // é o item que NÃO fecha (o `Select` de hoje fecha). A regra é do componente,
  // e por isso o gatilho é um botão com `aria-expanded` em vez de um `Select`.
  const opcoesDoSeletor = [
    ...vocabularioDoSeletor,
    ...etiquetasForaDoVocabulario,
  ];
  /**
   * A BUSCA DENTRO DO SELETOR (#2498) — e ela é de propósito SEM consulta.
   *
   * O vocabulário inteiro já está no navegador (as mesmas duas caixas que o
   * filtro consulta), então filtrar aqui custa um `filter` em memória. O que a
   * busca NÃO pode fazer é mexer em `value`: `tag`/`tagMode` são a CHAVE da
   * query de contagens e do pedido da lista, e cada tecla que os alterasse
   * mandaria uma ida ao servidor por caractere digitado — o oposto do que a
   * issue pede.
   *
   * O estado mora aqui e é ZERADO ao fechar o menu (`onOpenChange`): um termo
   * esquecido reabriria o seletor já filtrado, sem dizer que há filtro — a
   * mesma tela que mente que esta entrega existe para matar.
   */
  const [buscaDeEtiqueta, setBuscaDeEtiqueta] = useState("");
  // Os DOIS lados pela régua de acento do repo (`termoSemAcento`, #4410):
  // `toLocaleLowerCase` dobra CAIXA e não ACENTO, então `orcamento` não achava
  // a etiqueta "Orçamento enviado".
  const termoDaEtiqueta = termoSemAcento(buscaDeEtiqueta.trim());
  const opcoesVisiveis = termoDaEtiqueta
    ? opcoesDoSeletor.filter((tag) => termoSemAcento(tag).includes(termoDaEtiqueta))
    : opcoesDoSeletor;
  const alternaEtiqueta = (tag: string) => {
    const escolhida = etiquetas.includes(tag);
    const proximas = escolhida ? etiquetas.filter((t) => t !== tag) : [...etiquetas, tag];
    onChange({
      ...value,
      tag: proximas.length === 0 ? undefined : proximas,
      // O `modo` só faz sentido com DUAS: ao voltar para uma etiqueta só, ele
      // sai, porque `?tag=vip&modo=ou` é um link que não significa nada e
      // polui a URL (e a chave de cache do react-query) à toa.
      tagMode: proximas.length > 1 ? value.tagMode : undefined,
    });
  };

  // O timer lê o valor MAIS RECENTE, não o do render em que foi agendado.
  //
  // Antes, o efeito dependia só de `[searchInput]` e a closure capturava `value`
  // inteiro — `tab` incluso. Digitar e trocar de aba em menos de 250 ms fazia o
  // timer disparar com a aba VELHA e devolver o operador à aba anterior, sem ele
  // ter pedido. Some em teste manual: quem sabe do defeito digita devagar.
  //
  // As refs são o que permite manter `[searchInput]` como única dependência (pôr
  // `value`/`onChange` ali reagendaria o timer a cada render e a busca nunca
  // fecharia) SEM pagar o preço da closure velha.
  const valorRef = useRef(value);
  const onChangeRef = useRef(onChange);
  // A atualização vai num efeito, e não no corpo do render: escrever em ref
  // durante a renderização é proibido pela regra `react-hooks/refs` — o React
  // pode renderizar sem efetivar, e aí a ref passa a apontar para um estado que
  // nunca chegou à tela. O efeito roda depois do commit, quando `value` é real.
  useEffect(() => {
    valorRef.current = value;
    onChangeRef.current = onChange;
  });

  useEffect(() => {
    const t = setTimeout(() => {
      const atual = valorRef.current;
      if (searchInput !== atual.search) {
        // Marca ANTES de propagar: se o efeito de sincronização rodar depois de
        // a pessoa ter digitado mais uma tecla, ele veria o valor que ESTE campo
        // acabou de mandar e o adotaria por cima do que já está na tela. Sem
        // teste que alcance — ver o aviso no efeito lá em cima.
        propagado.current = searchInput;
        onChangeRef.current({ ...atual, search: searchInput });
      }
    }, 250);
    return () => clearTimeout(t);
  }, [searchInput]);

  /**
   * LIMPAR A BUSCA — o X do campo e o Esc.
   *
   * Sem isto, voltar a ver a lista inteira pedia selecionar o termo e apagar:
   * um gesto que ninguém adivinha, e que no celular vira três toques. O X só
   * aparece com texto escrito, e o Esc consome o gesto apenas quando há o que
   * limpar — campo vazio, a tecla segue subindo para quem mais escuta.
   *
   * Propaga NA HORA, sem esperar o debounce de 250 ms: limpar é um gesto único,
   * não digitação. A marca em `propagado` é a mesma do timer — sem ela o efeito
   * de sincronização veria `value.search` mudar por fora e reinjetaria o termo
   * que a pessoa acabou de apagar (a corrida descrita acima).
   */
  const campoDeBusca = useRef<HTMLInputElement>(null);
  const limparBusca = useCallback(() => {
    const atual = valorRef.current;
    propagado.current = "";
    setSearchInput("");
    if (atual.search !== "") onChangeRef.current({ ...atual, search: "" });
  }, []);

  // Número, etiqueta, atendente e fila: um só pedaço de árvore, desenhado no
  // bloco estático do computador OU na gaveta do celular (#5465).
  const temSeletoresDeFiltro =
    showChannelSwitch || mostrarSeletorDeTag || mostrarSeletorDeAtendente || mostrarSeletorDeFila;
  //
  // Cada seletor é uma peça solta: a gaveta do celular os arruma em cápsulas
  // lado a lado, e o painel do computador em linhas com rótulo (o painel que
  // trocou a fila que rolava escondida). Os controles são os MESMOS.
  const seletorDeNumero = showChannelSwitch && (
            <Select
              value={value.channel_session_id ?? "all"}
              onValueChange={(v) =>
                onChange({ ...value, channel_session_id: v === "all" ? undefined : v })
              }
            >
              <SelectTrigger
                className={cn(
                  "h-8 min-w-0 flex-1 rounded-full border-transparent bg-surface-elevated px-3 text-xs shadow-none",
                  value.channel_session_id != null && "border-accent bg-accent-soft text-accent",
                )}
                aria-label={t("Filtrar por número de WhatsApp")}
              >
                <SelectValue placeholder={t("Todos os números")} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t("Todos os números")}</SelectItem>
                {filtroForaDaLista && value.channel_session_id != null && (
                  <SelectItem value={value.channel_session_id}>{t("Número removido")}</SelectItem>
                )}
                {channels?.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {/* #5469: o mesmo ponto de cor do rótulo da conversa, para
                        "Todos os números" dizer qual é qual sem abrir o menu
                        duas vezes. O nome ao lado é a informação. */}
                    <span className="flex items-center gap-1.5">
                      <PontoDoCanal canalId={c.id} />
                      {channelLabel(c)}
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
  );

  const seletorDeTag = mostrarSeletorDeTag && (
            <DropdownMenu
              onOpenChange={(aberto) => {
                // `menuDeEtiquetaAberto` é o que impede a condição de
                // desmontar o popover com ele aberto — ver o comentário de
                // `mostrarSeletorDeTag`. Não abre nada à força: só registra.
                setMenuDeEtiquetaAberto(aberto);
                if (!aberto) setBuscaDeEtiqueta("");
              }}
            >
              {/*
                ⚠️ POR QUE ISTO DEIXOU DE SER UM `Select` (#1274).
                O `Select` do Radix é de escolha ÚNICA e — o que mata a
                multi-seleção — FECHA o menu a cada item escolhido. Para uma
                etiqueta só isso era certo; para duas, o operador teria de
                reabrir o menu entre a primeira e a segunda, e o custo do
                segundo clique é o que faz a feature parecer idiota. O
                `DropdownMenuCheckboxItem` marca e NÃO fecha, que é a
                diferença entre um filtro de duas etiquetas e um formulário.

                O gatilho continua com `aria-label="Filtrar por tag"` e a MESMA
                aparência de cápsula, porque quem procura este controle no
                Inbox (e o teste `inbox-filtro-de-tag-nao-desmonta`, que
                vigia a desmontagem) não pode ver o filtro mudar de figura.
              */}
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className={cn(
                    "h-8 min-w-0 flex-1 truncate rounded-full border border-transparent bg-surface-elevated px-3 text-left text-xs shadow-none",
                    "focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
                    etiquetas.length > 0 && "border-accent bg-accent-soft text-accent",
                  )}
                  aria-label={t("Filtrar por tag")}
                >
                  {etiquetas.length > 0 ? (
                    <span className="inline-flex items-center gap-1">
                      {/* O CHIP da primeira etiqueta + o resto resumido: a coluna
                          é de 280 px e três chips não cabem. A cor continua sendo
                          a mesma que a lista mostra ao lado — mesma razão do
                          `border-accent`, que é o que faz o filtro ativo se
                          reconhecer de relance. */}
                      <ChipDeEtiqueta tag={etiquetas[0]!} className="h-5 px-1.5 text-xs" />
                      {etiquetas.length > 1 && (
                        <span className="tabular-nums text-xs">+{etiquetas.length - 1}</span>
                      )}
                    </span>
                  ) : (
                    t("Todas as tags")
                  )}
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-64">
                <DropdownMenuLabel>{t("Todas as tags")}</DropdownMenuLabel>
                {/* ESTADO (a): enquanto o vocabulário não chegou, o menu diz
                    que está carregando em vez de parecer uma lista vazia.
                    `status`, e não `alert`: não é erro, é espera. */}
                {estadoDoVocabulario === "carregando" && (
                  <p role="status" className="px-2 pb-1 text-xs text-text-subtle">
                    {t("Carregando etiquetas…")}
                  </p>
                )}
                {/*
                  A BUSCA (#2498): filtra o vocabulário que já está aqui dentro,
                  sem tocar em `value` — ver o comentário junto de
                  `opcoesVisiveis`. Ela fica ACIMA dos itens de propósito: o
                  "Todas as tags" (que limpa o filtro) e o E/OU continuam
                  alcançáveis mesmo com a lista toda filtrada, que é quando mais
                  se precisa deles.
                */}
                {opcoesDoSeletor.length > 0 && (
                  <div className="px-2 pb-1">
                    <Input
                      value={buscaDeEtiqueta}
                      onChange={(e) => setBuscaDeEtiqueta(e.target.value)}
                      onKeyDown={(e) => {
                        // O typeahead do Radix lê QUALQUER tecla imprimível que
                        // suba do conteúdo e salta o foco para o item que começa
                        // com ela — dentro de um campo de texto isso rouba a
                        // segunda letra. `stopPropagation` só nas caracteres:
                        // Escape continua subindo e fecha o menu.
                        if (e.key.length === 1) e.stopPropagation();
                      }}
                      placeholder={t("Buscar etiqueta")}
                      aria-label={t("Buscar etiqueta")}
                      className="h-8 w-full rounded-md border border-border bg-background px-2 text-xs shadow-none focus-visible:border-border"
                    />
                  </div>
                )}
                <DropdownMenuItem
                  onClick={() => onChange({ ...value, tag: undefined, tagMode: undefined })}
                >
                  {t("Todas as tags")}
                </DropdownMenuItem>
                {/*
                  O E/OU só aparece havendo DUAS etiquetas. Com uma só o parâmetro
                  não muda o resultado, e um botão que não muda nada é um
                  controle morto — a mesma razão pela qual o seletor some quando
                  a organização não tem vocabulário.
                */}
                {etiquetas.length > 1 && (
                  <>
                    <DropdownMenuSeparator />
                    {/* Rádio, e não item comum: marca o modo ATIVO (e só ele) e
                        expõe `aria-checked` a quem usa leitor de tela. */}
                    <DropdownMenuRadioGroup
                      value={value.tagMode === "ou" ? "ou" : "e"}
                      onValueChange={(modo) =>
                        onChange({ ...value, tagMode: modo === "ou" ? "ou" : undefined })
                      }
                    >
                      <DropdownMenuRadioItem value="e">{t("Todas (E)")}</DropdownMenuRadioItem>
                      <DropdownMenuRadioItem value="ou">
                        {t("Qualquer uma (OU)")}
                      </DropdownMenuRadioItem>
                    </DropdownMenuRadioGroup>
                  </>
                )}
                <DropdownMenuSeparator />
                {/* As órfãs entram na lista: sem elas o gatilho mostraria o
                    resumo de um filtro cujas opções não estão mais lá, e o
                    operador não teria como tirá-las. */}
                {opcoesVisiveis.map((tag) => (
                  <DropdownMenuCheckboxItem
                    key={tag}
                    checked={etiquetas.includes(tag)}
                    onCheckedChange={() => alternaEtiqueta(tag)}
                    onSelect={(e) => e.preventDefault()}
                  >
                    {/* Ponto, não chip: a opção é uma linha de 280 px que já
                        divide espaço com o filtro de número. O nome continua
                        sendo o que se lê; a cor só acelera o reconhecimento
                        de quem já conhece o vocabulário da operação. */}
                    <span className="inline-flex items-center gap-2">
                      <PontoDaEtiqueta tag={tag} />
                      {tag}
                    </span>
                  </DropdownMenuCheckboxItem>
                ))}
                {/* Dizer que NADA casou é diferente de uma lista vazia: sem
                    esta linha o operador lê um menu em branco e acha que o
                    seletor quebrou. Só existe quando há busca — sem termo,
                    lista vazia é o caso "organização sem etiqueta", que o
                    seletor nem deveria estar desenhando. */}
                {termoDaEtiqueta !== "" && opcoesVisiveis.length === 0 && (
                  <p className="px-2 py-1.5 text-xs text-text-subtle">
                    {t("Nenhuma etiqueta com esse texto")}
                  </p>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
  );

  const seletorDeAtendente = mostrarSeletorDeAtendente && (
            <SeletorDeAtendente
              value={value.assigned_to}
              onChange={(atendente) => onChange({ ...value, assigned_to: atendente })}
            />
  );

  // A FILA (#3876) ganha LINHA PRÓPRIA na gaveta, e não a quarta cápsula da
  // fileira de cima: aquela linha divide 280 px entre número, etiqueta e
  // atendente, e um quarto controle truncaria os quatro. A cor (migration 9084)
  // aparece no item e no gatilho, porque o `SelectValue` desenha os filhos do
  // item escolhido. Sem cor, nada muda: o ponto só existe quando a fila
  // declarou uma.
  const seletorDeFila = mostrarSeletorDeFila && (
          <Select
            value={value.sector_id ?? "todas"}
            onValueChange={(v) =>
              onChange({ ...value, sector_id: v === "todas" ? undefined : v })
            }
          >
            <SelectTrigger
              data-testid="filtro-de-fila"
              className={cn(
                "h-8 min-w-0 flex-1 rounded-full border-transparent bg-surface-elevated px-3 text-xs shadow-none",
                value.sector_id != null && "border-accent bg-accent-soft text-accent",
              )}
              aria-label={t("Filtrar por fila")}
            >
              <SelectValue placeholder={t("Todas as filas")} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="todas">{t("Todas as filas")}</SelectItem>
              {/* Fila apagada com o filtro ainda ligado: sem esta linha o
                  gatilho mostraria um resumo de filtro que não está mais na
                  lista, e não haveria como desligá-lo. A mesma válvula do
                  seletor de número (`Número removido`). */}
              {filaForaDaLista && value.sector_id != null && (
                <SelectItem value={value.sector_id}>{t("Fila removida")}</SelectItem>
              )}
              {filas.map((fila) => (
                <SelectItem key={fila.id} value={fila.id}>
                  <OpcaoDaFila fila={fila} esperando={counts?.por_fila?.[fila.id]} />
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
  );

  const seletoresDeFiltro = (
    <>
      {(showChannelSwitch || mostrarSeletorDeTag || mostrarSeletorDeAtendente) && (
        <div className="flex gap-2">
          {seletorDeNumero}
          {seletorDeTag}
          {seletorDeAtendente}
        </div>
      )}
      {mostrarSeletorDeFila && <div className="flex gap-2">{seletorDeFila}</div>}
    </>
  );

  return (
    <div className="border-b border-border bg-background">
      <div className="space-y-2 px-3 pt-2 pb-2 md:pt-3">
        {/* A raiz da gaveta do celular (#5465) envolve o bloco para o gatilho
            («Filtros», na linha da busca) e o conteúdo (abaixo) dividirem o
            mesmo estado. Ela não desenha nada no DOM. */}
        <Sheet open={filtrosAbertos} onOpenChange={setFiltrosAbertos}>
          {/* A LINHA DA BUSCA FICA SÓ COM QUEM PROCURA (revisto do #6051).
              Do #6051 o campo pedia a linha inteira (`md:basis-full`) e os chips
              desciam — o que resolvia os ~92 px de campo, mas punha uma faixa a
              mais no topo. Aqui ele divide a linha só com o que é da própria
              linha: a ação que vem de fora (`acaoDaBusca`) e, no celular, o
              botão «Filtros» (#5465). Os chips e os seletores foram para a fila
              única abaixo, então o campo cresce de novo sem empilhar nada. */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-0 flex-1">
              <MagnifyingGlass
                size={15}
                weight="regular"
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-subtle"
                aria-hidden
              />
              {/* "texto das mensagens", e não "última mensagem": desde a #1355 a
                  busca alcança o CORPO de qualquer mensagem da conversa (índice
                  trigram em `messages.body`, migration 9643) e devolve o trecho
                  casado na linha. O que continua fora: anexo e áudio transcrito —
                  o placeholder promete o que o backend faz, nem mais nem menos. */}
              <Input
                ref={campoDeBusca}
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                onKeyDown={(e) => {
                  // Esc limpa o campo, como na busca dentro da conversa
                  // (`InboxLayout.tsx`, "Fechar busca"). Com o campo já vazio a
                  // tecla NÃO é consumida.
                  if (e.key === "Escape" && searchInput !== "") {
                    e.stopPropagation();
                    limparBusca();
                  }
                }}
                placeholder={t("Buscar por nome, telefone ou texto das mensagens…")}
                className={cn(
                  "h-9 rounded-full border-transparent bg-surface-elevated pl-9 shadow-none focus-visible:border-border focus-visible:bg-background",
                  // Espaço para o X: sem ele o texto passa por baixo do botão.
                  searchInput !== "" && "pr-9 pointer-coarse:pr-11",
                )}
                aria-label={t("Buscar conversas")}
              />
              {/* O X só existe com texto escrito: com o campo vazio não há o que
                  limpar, e um botão permanentemente apagado na linha da busca
                  rouba espaço dos chips "Não lidos"/"Grupos". */}
              {searchInput !== "" && (
                <button
                  type="button"
                  onClick={() => {
                    limparBusca();
                    // O X some ao limpar; sem isto o foco cai no <body> e quem
                    // usa teclado ou leitor de tela perde o lugar.
                    campoDeBusca.current?.focus();
                  }}
                  aria-label={t("Limpar busca")}
                  title={t("Limpar busca")}
                  className="absolute right-1 top-1/2 flex h-7 w-7 -translate-y-1/2 pointer-coarse:right-0 pointer-coarse:size-11 items-center justify-center rounded-full text-text-subtle transition-colors hover:bg-surface-elevated hover:text-text-muted focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <X size={14} aria-hidden />
                </button>
              )}
            </div>
            {/*
              A AÇÃO DO TOPO ENTRA NA MESMA LINHA DA BUSCA (auditoria de design,
              G1): «Iniciar conversa» tinha faixa própria acima de tudo e gastava
              44 px de topo por um comando de uma vez por sessão. Aqui o campo
              divide a linha com o botão-ícone no computador e com «Filtros» no
              celular — nenhum dos dois rouba faixa de ninguém.
            */}
            {acaoDaBusca}
            <VagaDoAssistente local="busca" />
            {/* A PORTA DA GAVETA (#5465). O número é o que impede a porta cega:
                com três filtros ligados e escondidos, a lista vazia parecia
                defeito. É o `SheetTrigger` da gaveta: ele dá `aria-haspopup`,
                `aria-expanded` e `aria-controls`, e é para ele que o foco volta
                quando a gaveta fecha (sem gatilho registrado, o Radix devolve o
                foco ao `body`). */}
            <SheetTrigger asChild>
              <button
                type="button"
                data-testid="abrir-filtros"
                className={cn(
                  "ds-alvo-44 flex h-9 shrink-0 items-center gap-1 rounded-full border px-3 text-xs font-medium transition-colors md:hidden",
                  "focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
                  filtrosAtivos > 0
                    ? "border-accent bg-accent text-accent-foreground"
                    : "border-border bg-transparent text-text-muted hover:bg-surface-elevated",
                )}
              >
                <Funnel size={14} aria-hidden />
                {t("Filtros")}
                {filtrosAtivos > 0 && (
                  <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-accent-foreground/20 px-1 text-xs font-semibold tabular-nums">
                    {filtrosAtivos}
                  </span>
                )}
              </button>
            </SheetTrigger>
          </div>

          {/* A GAVETA DO CELULAR (#5465) — o `Sheet` do repo (Radix Dialog), e não
              um painel feito à mão: é ele que dá Esc para fechar, foco preso
              dentro enquanto aberta, foco de volta ao botão "Filtros" ao fechar e
              `role="dialog"` com nome. A primeira versão era um `div` fixo, e
              medido no celular o Esc não fechava e o 7º Tab saía para a lista.

              Os controles são os MESMOS (`seletoresDeFiltro`, mesmo `value`, mesmo
              `onChange`): fechada, a gaveta não existe na árvore, e aberta o resto
              da tela fica `aria-hidden` — uma instância visível de cada controle. */}
          <SheetContent
            side="bottom"
            data-testid="gaveta-de-filtros"
            aria-describedby={undefined}
            className="max-h-[85dvh] space-y-2 overflow-y-auto rounded-t-2xl px-4 pt-4 pb-[calc(env(safe-area-inset-bottom)+1rem)] md:hidden"
          >
            <SheetTitle className="flex h-11 items-center text-sm">{t("Filtros")}</SheetTitle>
            <div className="flex gap-2">
              <button
                type="button"
                aria-pressed={value.onlyUnread}
                onClick={() => onChange({ ...value, onlyUnread: !value.onlyUnread })}
                className={cn(
                  "h-9 flex-1 rounded-full border px-3 text-xs font-medium transition-colors",
                  "focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
                  value.onlyUnread
                    ? "border-accent bg-accent text-accent-foreground"
                    : "border-border bg-transparent text-text-muted hover:bg-surface-elevated",
                )}
              >
                {t("Não lidos")}
              </button>
              <button
                type="button"
                aria-pressed={value.onlyGroups ?? false}
                onClick={() => onChange({ ...value, onlyGroups: !value.onlyGroups })}
                className={cn(
                  "h-9 flex-1 rounded-full border px-3 text-xs font-medium transition-colors",
                  "focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
                  value.onlyGroups
                    ? "border-accent bg-accent text-accent-foreground"
                    : "border-border bg-transparent text-text-muted hover:bg-surface-elevated",
                )}
              >
                {t("Grupos")}
              </button>
            </div>
            {seletoresDeFiltro}
          </SheetContent>
        </Sheet>
      </div>

      {/* As setas aparecem só quando há abas fora da área visível; a faixa e o
          sublinhado continuam com a altura compacta do Inbox.

          `flex-wrap` + `gap-x-1` (#2745) — A FAIXA QUEBRA EM VEZ DE ESCONDER.
          Medido em browser real, com o CSS do produto compilado e a fonte
          verdadeira (`tests/sonda-abas-inbox-1280.test.tsx`), as seis abas
          somam 358px de rótulo+contagem e 378px com o gap de 4px; a coluna da
          lista vale de 240 (mínimo do arraste, `LIMITES_LISTA`) a 520px, e o
          padrão da faixa `xl` — a janela de 1280px da issue — é 272px. Sem
          quebra, o `overflow-x-auto` rolava 191px na coluna de 272 e 13px na
          de 450: "Fechadas" cortada e "Arquivadas" escondida atrás da seta,
          que era exatamente o corte medido. Agora, na mesma medição: 2 linhas
          (68px) em 272, 1 linha (30px) em 450, e as seis dentro da coluna em
          toda a faixa — rolagem zero.

          `shrink-0` + `whitespace-nowrap` seguem valendo: rótulo não encolhe
          nem parte no meio. O `gap-x-1` só aperta onde não há folga (com
          `justify-between` a sobra continua distribuída, então a faixa larga
          não muda de figura) — e é o que leva 272px de 3 linhas para 2. A
          seta de rolagem fica sendo o que sempre foi: reserva para o caso em
          que UMA aba sozinha não cabe (zoom alto, coluna arrastada no mínimo).

          Só o LAYOUT mudou: `value.tab`, `onChange`, `visibleInboxTabs` e
          `countFor` estão byte a byte como estavam — a aba continua o mesmo
          filtro com o mesmo rótulo, e "Automático" continua "Automático". */}
      <Tabs
        value={value.tab}
        onValueChange={(v) => onChange(comAba(value, v as InboxTab))}
        className="px-3"
      >
        <div className="flex items-center gap-1">
          {moreTabs.left ? (
            <button
              type="button"
              onClick={() => moveTab(-1)}
              aria-label={t("Aba anterior")}
              className="ds-alvo-44 flex w-4 shrink-0 items-center justify-center text-text-muted hover:text-text focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring max-md:hidden"
            >
              <CaretLeft size={13} aria-hidden />
            </button>
          ) : (
            <span className="w-4 shrink-0 max-md:hidden" aria-hidden />
          )}
          <TabsList
            ref={tabsListRef}
            onScroll={updateMoreTabs}
            /* CELULAR (#5465): quatro abas numa linha só, sem rolagem. As de
               histórico continuam na árvore (o `max-md:hidden` do gatilho é
               CSS, não `slice`) porque elas são o mesmo filtro e o mesmo
               contador — quem as alcança no telefone é o menu único ao lado.

               Largura NATURAL, e não colunas iguais: medido a 320 px, quatro
               colunas iguais davam 46 px a cada aba, e "Automático" (54 px de
               rótulo, mais o selo) cortava em «Autom…» enquanto "Fila" sobrava.
               Com `justify-between` cada aba ocupa o que o rótulo pede e a
               sobra vira espaço entre elas. `flex-nowrap` vence o `flex-wrap`
               abaixo do `md`; do `md` para cima nada mudou. */
            className="h-auto min-w-0 flex-1 flex-wrap justify-between gap-x-1 gap-y-2 rounded-none bg-transparent p-0 [scrollbar-width:none] max-md:flex-nowrap max-md:gap-x-0.5 max-md:overflow-visible"
          >
            {tabs.map((tab) => {
              const meta = INBOX_TABS.find((t) => t.value === tab)!;
              const count = countFor[tab];
              const truncada =
                (tab === "closed" || tab === "archived") && contagensTruncadas.includes(tab);
              const foraDaLinha = abasDaGaveta.includes(tab);
              return (
                <TabsTrigger
                  key={tab}
                  value={tab}
                  className={cn(
                    "shrink-0 gap-1 rounded-none border-b-2 border-transparent px-0 pb-2 pt-1 text-xs font-medium text-text-muted data-[state=active]:border-accent data-[state=active]:bg-transparent data-[state=active]:text-text data-[state=active]:shadow-none",
                    // `max-md:shrink` + `min-w-0`: se a tela for estreita
                    // demais até para a largura natural, o rótulo corta com
                    // «…» em vez de empurrar a linha para fora da tela.
                    "max-md:min-w-0 max-md:shrink max-md:gap-0.5 max-md:text-xs max-md:whitespace-nowrap",
                    foraDaLinha && "max-md:hidden",
                  )}
                >
                  <span className="max-md:truncate">{t(meta.label)}</span>
                  {depoisDeMontar && typeof count === "number" && count > 0 && (
                    <span
                      /* Selo, e não número solto (#5465): com o contador em
                         `text-xs` ao lado do rótulo, a linha lia como
                         "Automático12" — o mesmo peso visual do nome da aba.
                         O selo separa os dois sem mudar o texto. */
                      data-testid="contador-da-aba"
                      className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-surface-elevated px-1 text-xs font-semibold tabular-nums text-text-subtle"
                      title={
                        truncada
                          ? t("Mais de 99: esta aba conta o histórico inteiro")
                          : undefined
                      }
                    >
                      {/* `99+` e não `100`: no teto o total não foi contado, e um
                          número com cara de exato seria a mesma mentira do
                          `count: planned` por outra porta (#4451). */}
                      {truncada ? `${count}+` : count}
                    </span>
                  )}
                  {depoisDeMontar && tab === "mine" && minhasNaoLidas > 0 && (
                    <span
                      data-testid="nao-lidas-da-aba"
                      className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-400 px-1 text-xs font-semibold tabular-nums text-black"
                      title={`${minhasNaoLidas} ${t("conversas suas não lidas")}`}
                    >
                      {minhasNaoLidas}
                    </span>
                  )}
                </TabsTrigger>
              );
            })}
          </TabsList>
          {moreTabs.right ? (
            <button
              type="button"
              onClick={() => moveTab(1)}
              aria-label={t("Próxima aba")}
              className="ds-alvo-44 flex w-4 shrink-0 items-center justify-center text-text-muted hover:text-text focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring max-md:hidden"
            >
              <CaretRight size={13} aria-hidden />
            </button>
          ) : (
            <span className="w-4 shrink-0 max-md:hidden" aria-hidden />
          )}
          {/* O MENU DAS ABAS (#3313): as ocultas e a porta para organizar.
              Só no computador — no celular quem faz o papel dele é o menu
              único logo abaixo (#5465).
              Fica FORA do `TabsList` — dentro dele seria um item a mais num
              `tablist`, que o leitor de tela anunciaria como aba.

              Três caras, um botão só:
                - a aba aberta está oculta → o nome dela, marcado como ativa;
                - há ocultas → "Mais";
                - nenhuma oculta → só os três pontos (a porta para organizar). */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                data-testid="menu-das-abas"
                aria-label={nomeDoMenuDasAbas}
                title={ocultas.length === 0 ? t("Personalizar abas") : undefined}
                data-state-aba={ativaOculta ? "active" : undefined}
                className={cn(
                  "flex shrink-0 items-center gap-1 self-start rounded-none border-b-2 border-transparent pb-2 pt-1 text-xs font-medium text-text-muted hover:text-text focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring max-md:hidden",
                  ativaOculta && "border-accent text-text",
                )}
              >
                {ativaOculta ? (
                  <>
                    {rotuloDaAba(value.tab)}
                    {depoisDeMontar && typeof contadorDaAtiva === "number" && contadorDaAtiva > 0 && (
                      <span className="text-xs tabular-nums text-text-subtle">{contadorDaAtiva}</span>
                    )}
                    <CaretDown size={11} aria-hidden />
                  </>
                ) : ocultas.length > 0 ? (
                  <>
                    {t("Mais")}
                    <CaretDown size={11} aria-hidden />
                  </>
                ) : (
                  <DotsThree size={14} weight="bold" aria-hidden />
                )}
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52">
              {ocultas.length > 0 && (
                <>
                  <DropdownMenuLabel className="text-xs">{t("Abas ocultas")}</DropdownMenuLabel>
                  <DropdownMenuRadioGroup
                    value={ativaOculta ? value.tab : ""}
                    onValueChange={(v) => onChange(comAba(value, v as InboxTab))}
                  >
                    {ocultas.map((tab) => {
                      const count = countFor[tab];
                      return (
                        <DropdownMenuRadioItem key={tab} value={tab} className="text-xs">
                          <span className="flex-1">{rotuloDaAba(tab)}</span>
                          {depoisDeMontar && typeof count === "number" && count > 0 && (
                            <span className="text-xs tabular-nums text-text-subtle">{count}</span>
                          )}
                        </DropdownMenuRadioItem>
                      );
                    })}
                  </DropdownMenuRadioGroup>
                  <DropdownMenuSeparator />
                </>
              )}
              <DropdownMenuItem className="text-xs" onSelect={() => setOrganizandoAbas(true)}>
                {t("Personalizar abas…")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          {/* O MENU ÚNICO DO CELULAR (#5465) — situação + abas ocultas +
              "Personalizar abas…", num gatilho só.

              Eram dois gatilhos lado a lado (o do #3313 e um de situação), os
              dois com «⋯»: medido a 375 px, juntos comiam ~60 px da linha — o
              que cortava "Automático", "Minhas" e "Todas" — e ninguém sabia
              qual abria o quê. Um gatilho só devolve o espaço e a pergunta.

              No computador ele não existe: lá Fechadas, Arquivadas e Pessoal
              já são abas da faixa, e o menu do #3313 segue como era. */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                data-testid="menu-de-situacao"
                aria-label={
                  ativaForaDaLinha ? `${rotuloDaAba(value.tab)} · ${t("Situação e abas")}` : t("Situação e abas")
                }
                className={cn(
                  "ds-alvo-44 flex h-9 shrink-0 items-center justify-center gap-0.5 rounded-full text-xs font-medium text-text-muted hover:bg-surface-elevated focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring md:hidden",
                  // Só os três pontos: 32 px de alvo, dos quais 4 avançam
                  // sobre o respiro da borda — cada pixel daqui é rótulo.
                  ativaForaDaLinha ? "px-2 text-accent" : "-mr-1 w-8",
                )}
              >
                {ativaForaDaLinha ? (
                  <>
                    {rotuloDaAba(value.tab)}
                    <CaretDown size={11} aria-hidden />
                  </>
                ) : (
                  <DotsThree size={16} weight="bold" aria-hidden />
                )}
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52">
              {abasDaGaveta.length > 0 && (
                <>
                  <DropdownMenuLabel className="text-xs">{t("Situação")}</DropdownMenuLabel>
                  <DropdownMenuRadioGroup
                    value={ativaNaGaveta ? value.tab : ""}
                    onValueChange={(v) => onChange(comAba(value, v as InboxTab))}
                  >
                    {abasDaGaveta.map((aba) => {
                      const count = countFor[aba];
                      const truncada =
                        (aba === "closed" || aba === "archived") && contagensTruncadas.includes(aba);
                      return (
                        <DropdownMenuRadioItem
                          key={aba}
                          value={aba}
                          data-testid={`situacao-${aba}`}
                          className="text-xs"
                        >
                          <span className="flex-1">{rotuloDaAba(aba)}</span>
                          {depoisDeMontar && typeof count === "number" && count > 0 && (
                            <span className="text-xs tabular-nums text-text-subtle">
                              {truncada ? `${count}+` : count}
                            </span>
                          )}
                        </DropdownMenuRadioItem>
                      );
                    })}
                  </DropdownMenuRadioGroup>
                  <DropdownMenuSeparator />
                </>
              )}
              {ocultas.length > 0 && (
                <>
                  <DropdownMenuLabel className="text-xs">{t("Abas ocultas")}</DropdownMenuLabel>
                  <DropdownMenuRadioGroup
                    value={ativaOculta ? value.tab : ""}
                    onValueChange={(v) => onChange(comAba(value, v as InboxTab))}
                  >
                    {ocultas.map((tab) => {
                      const count = countFor[tab];
                      return (
                        <DropdownMenuRadioItem key={tab} value={tab} className="text-xs">
                          <span className="flex-1">{rotuloDaAba(tab)}</span>
                          {depoisDeMontar && typeof count === "number" && count > 0 && (
                            <span className="text-xs tabular-nums text-text-subtle">{count}</span>
                          )}
                        </DropdownMenuRadioItem>
                      );
                    })}
                  </DropdownMenuRadioGroup>
                  <DropdownMenuSeparator />
                </>
              )}
              <DropdownMenuItem className="text-xs" onSelect={() => setOrganizandoAbas(true)}>
                {t("Personalizar abas…")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </Tabs>

      {/*
        A LINHA DE FILTROS DO COMPUTADOR, abaixo das abas: a aba diz ONDE se
        olha, os filtros refinam dentro dela. «Filtros · N» abre o painel;
        «Não lidos» é o filtro de todo dia e fica fora; a ordem vai à direita.
        No celular só a ordem aparece aqui — o resto mora na gaveta (#5465).
      */}
      <div
        data-testid="linha-de-filtros"
        className={cn(
          "@container items-center gap-2 border-t border-border px-3 py-2 max-md:border-t-0 max-md:border-b max-md:py-px",
          ordenacao ? "flex" : "hidden md:flex",
        )}
      >
        <div className="hidden shrink-0 items-center gap-2 md:flex">
          <button
            type="button"
            data-testid="abrir-painel-de-filtros"
            aria-expanded={painelAberto}
            aria-controls={idDoPainel}
            onClick={() => setPainelAberto((aberto) => !aberto)}
            className={cn(
              "inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors md:pointer-fine:h-8",
              "focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
              filtrosDoPainel > 0 || painelAberto
                ? "border-accent bg-accent-soft text-accent"
                : "border-border bg-transparent text-text-muted hover:bg-surface-elevated hover:text-text",
            )}
          >
            <SlidersHorizontal size={14} aria-hidden />
            {t("Filtros")}
            {filtrosDoPainel > 0 && <span className="tabular-nums">· {filtrosDoPainel}</span>}
          </button>
          <button
            type="button"
            aria-pressed={value.onlyUnread}
            onClick={() => onChange({ ...value, onlyUnread: !value.onlyUnread })}
            className={cn(
              "h-9 shrink-0 rounded-full border px-3 text-xs font-medium transition-colors md:pointer-fine:h-8",
              "focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
              value.onlyUnread
                ? "border-accent bg-accent-soft text-accent"
                : "border-border bg-transparent text-text-muted hover:bg-surface-elevated hover:text-text",
            )}
          >
            {t("Não lidos")}
          </button>
        </div>
        {ordenacao && <div className="flex min-w-0 items-center md:ml-auto">{ordenacao}</div>}
      </div>

      {/* O PAINEL. Rótulo à esquerda e controle com a largura que sobra: nada
          rola, nada corta. `hidden` quando fechado — ver `painelAberto`. */}
      <div
        id={idDoPainel}
        data-testid="painel-de-filtros"
        hidden={!painelAberto}
        className="max-md:hidden px-3 pb-3"
      >
        <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-2 rounded-lg border border-border p-3 text-xs">
          <div className={LINHA_DO_PAINEL}>
          <span className="text-text-muted">{t("Tipo")}</span>
          <div className="flex gap-2" role="group" aria-label={t("Tipo de conversa")}>
            {(
              [
                [false, t("Todos")],
                [true, t("Grupos")],
              ] as const
            ).map(([grupos, rotulo]) => {
              const ativo = (value.onlyGroups ?? false) === grupos;
              return (
                <button
                  key={String(grupos)}
                  type="button"
                  aria-pressed={ativo}
                  onClick={() => onChange({ ...value, onlyGroups: grupos })}
                  className={cn(
                    "h-9 shrink-0 rounded-full border px-3 text-xs font-medium transition-colors md:pointer-fine:h-8",
                    "focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
                    ativo
                      ? "border-accent bg-accent-soft text-accent"
                      : "border-border bg-transparent text-text-muted hover:bg-surface-elevated hover:text-text",
                  )}
                >
                  {rotulo}
                </button>
              );
            })}
          </div>
          </div>
          {seletorDeNumero && (
            <div className={LINHA_DO_PAINEL}>
              <span className="text-text-muted">{t("Número")}</span>
              <div className="flex min-w-0">{seletorDeNumero}</div>
            </div>
          )}
          {seletorDeTag && (
            <div className={LINHA_DO_PAINEL}>
              <span className="text-text-muted">{t("Tags")}</span>
              <div className="flex min-w-0">{seletorDeTag}</div>
            </div>
          )}
          {seletorDeAtendente && (
            <div className={LINHA_DO_PAINEL}>
              <span className="text-text-muted">{t("Atendente")}</span>
              <div className="flex min-w-0">{seletorDeAtendente}</div>
            </div>
          )}
          {seletorDeFila && (
            <div className={LINHA_DO_PAINEL}>
              <span className="text-text-muted">{t("Fila")}</span>
              <div className="flex min-w-0">{seletorDeFila}</div>
            </div>
          )}
          {filtrosDoPainel > 0 && (
            <div className="col-span-2 flex justify-end">
              <button
                type="button"
                onClick={() => onChange(semFiltrosDoPainel(value))}
                className="rounded-md text-xs font-medium text-accent hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
              >
                {t("Limpar estes filtros")}
              </button>
            </div>
          )}
        </div>
      </div>
      <DialogoDasAbas
        aberto={organizandoAbas}
        onAbertoChange={setOrganizandoAbas}
        abas={abasDaPessoa}
        permitidas={permitidas}
        rotuloDe={rotuloDaAba}
        onSalvas={setAbasDaPessoa}
      />
    </div>
  );
}
