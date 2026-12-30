"use client";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, startTransition } from "react";
import { useT } from "@/hooks/i18n/useT";
import { useAgoraDaTela } from "@/hooks/system/useAgoraDaTela";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { useAuth, usePermission } from "@/hooks/auth/AuthProvider";
import { useSectors } from "@/hooks/team/useSectors";
import { roleAtLeast } from "@/lib/auth/types";
import { useBulkConversations, type AcaoEmLote } from "@/hooks/inbox/useBulkConversations";
import { useSelecaoEmLote } from "@/hooks/inbox/useSelecaoEmLote";
import { travasDoComposer } from "@/lib/inbox/travas-do-composer";
import { JanelaFechadaAviso } from "@/components/inbox/JanelaFechadaAviso";
import { NumeroForaDoAr } from "@/components/inbox/NumeroForaDoAr";
import { useClaimConversation } from "@/hooks/inbox/useClaimConversation";
import { useCloseConversation } from "@/hooks/inbox/useCloseConversation";
import { useMarkAsRead } from "@/hooks/inbox/useMarkAsRead";
import { gravarFiltrosLembrados, lerFiltrosLembrados } from "@/lib/inbox/filtros-lembrados";
import {
  useContatosDaBusca,
  useConversationsRealtime,
  type ConversationsFilters,
  type ConversationWithContact,
} from "@/hooks/inbox/useConversationsRealtime";
import { useConversation, isNotFound, leituraRecusada } from "@/hooks/inbox/useConversation";
import { useParticipantesDaConversa } from "@/hooks/inbox/useParticipantesDaConversa";
import { filtrarListaProtegida, useRecuperacaoDaConversa } from "@/hooks/inbox/useRecuperacaoDaConversa";
import { useTrocaDeOrganizacaoDaConversa } from "@/hooks/inbox/useTrocaDeOrganizacaoDaConversa";
import { ConversationList } from "./ConversationList";
import { CoresDosCanaisProvider } from "@/hooks/channels/useCoresDosCanais";
import { AvisoDeCanalPausado } from "./AvisoDeCanalPausado";
import { BarraDeAcoesEmLote } from "./BarraDeAcoesEmLote";
import { EtiquetarConversasEmLote } from "./EtiquetarConversasEmLote";
import { InboxFilters, type InboxFiltersValue, type InboxTab } from "./InboxFilters";
import { ChatThread } from "./ChatThread";
import { Composer, type ComposerHandle, type RascunhoDoComposer } from "./Composer";
import { ConversationHeader } from "./ConversationHeader";
import { BotaoIniciarConversa } from "./PainelIniciarConversa";
import { RetentionNotice } from "./RetentionNotice";
import { AvisoDeRitmo } from "./AvisoDeRitmo";
import { VagaDoAssistente } from "@/components/assistente-gerencial/VagaDoAssistente";
import { CRMSidePanel } from "./CRMSidePanel";
import { ColunaDaInbox } from "./ColunaDaInbox";
import { gradeDoDesktop } from "@/lib/inbox/hierarquia-da-inbox";
import { disposicaoDaTela, type LayoutDeExtensao } from "@/lib/extensions/layout";
import type { ModuloDaLateral } from "@/lib/inbox/modulos-da-lateral";
import type { AbaDaPessoa } from "@/lib/inbox/abas-da-inbox";
import type { Message as ConversationMensagem } from "@/lib/types/messaging";
import { InboxKeyboardShortcuts } from "./InboxKeyboardShortcuts";

import { ShortcutsHelpDialog } from "./ShortcutsHelpDialog";
import { EncaminharDialog } from "./EncaminharDialog";
import { useEncaminharMensagem } from "@/hooks/inbox/useEncaminharMensagem";
import { OpenConversationProvider } from "@/hooks/notifications/OpenConversationContext";
// ADR-05: ícone de feature sai do mapa canônico, nunca do pacote direto.
import {
  ArrowsDownUp,
  CaretDown,
  CaretLeft,
  ChatCircle,
  ClockCounterClockwise,
  Hourglass,
  IdentificationCard,
  MagnifyingGlass,
  X,
} from "@/lib/ui/icons";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { comandosDaFila } from "@/lib/inbox/comando-da-conversa";
import { togglePainelDoContato } from "@/app/actions/inbox/togglePainelDoContato";
import type { AvisoDeRascunho } from "@/lib/inbox/rascunho-sugerido";
import { buscaValeConsulta } from "@/lib/inbox/termo-de-busca";
import { useAutomaticoAtivo } from "@/hooks/ai/useAutomaticoAtivo";
import { useAlturaVisivel } from "@/lib/ui/altura-visivel";
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from "react";
import {
  LIMITES_FICHA,
  LIMITES_LISTA,
  faixaDaLargura,
  gravarLarguras,
  largurasPadrao,
  lerLarguras,
  moverPorSeta,
  resolverLarguras,
  type Faixa,
  type LargurasDoInbox,
} from "@/lib/inbox/larguras-do-inbox";

/**
 * QUAL COLUNA APARECE NO CELULAR — as duas saem da MESMA pergunta.
 *
 * Abaixo do `md` só cabe uma coluna por vez, então a lista e a conversa se
 * alternam. O defeito que esta função existe para tornar impossível é as duas
 * decidirem por dados DIFERENTES: a lista somia com `selectedId` (o id) e a
 * conversa aparecia com `selectedConversation` (o objeto já carregado). Entre
 * uma coisa e a outra existe uma janela em que nenhuma das duas aparece — e
 * essa janela tem dois casos reais no telefone:
 *
 *   1. o deep-link `/inbox/<id>`, enquanto a busca única ainda responde;
 *   2. a conversa fora do acesso, que é estado PERMANENTE — e cuja mensagem
 *      ("Conversa não encontrada") ficava escondida junto, deixando o dono
 *      numa tela branca sem nem o botão de voltar.
 *
 * Com uma pergunta só, "as duas escondidas" deixa de ser representável.
 * `md:flex` em ambas: no desktop as duas colunas convivem e a regra não vale.
 *
 * CONVERSA EM TELA CHEIA (F2 da ADR-0006). Escolhida, a conversa vira uma
 * camada `fixed` abaixo do `md`, em vez de um layout novo:
 *
 *   - `z-[45]` cobre o TopBar (z-20) e a barra de abas (z-40) sem que ninguém
 *     os edite, e fica abaixo das faixas de cima e dos portais Radix (z-50);
 *   - o topo desconta `--faixas-de-cima`: o aviso de canal caído é o único
 *     sinal de "nada entra nem sai" quando só há um número;
 *   - `--vv-topo`/`--vv-altura` (`useAlturaVisivel`) colam a camada na área
 *     visível com o teclado aberto; sem eles vale o `100dvh`;
 *   - a área segura de baixo sai quando o teclado abre, porque aí o indicador
 *     de home não está na tela.
 *
 * A lista fica `invisible`, e não `hidden`: sai da frente, do foco e da
 * árvore de acessibilidade, mas guarda a rolagem para quando a pessoa voltar.
 * Nenhum ancestral pode ter `transform`/`filter`/`contain` — isso quebraria o
 * `fixed`; o e2e `atender-pelo-celular` mede o topo.
 */
const CAMADA_DA_CONVERSA = [
  "max-md:fixed max-md:inset-x-0 max-md:z-[45] max-md:bg-background",
  "max-md:top-[max(var(--vv-topo,0px),var(--faixas-de-cima,0px))]",
  "max-md:h-[calc(var(--vv-topo,0px)+var(--vv-altura,100dvh)-max(var(--vv-topo,0px),var(--faixas-de-cima,0px)))]",
  "max-md:pt-[env(safe-area-inset-top)] max-md:pb-[env(safe-area-inset-bottom)] max-md:data-[teclado-aberto]:pb-0",
].join(" ");

export function colunasDoCelular(temSelecao: boolean): { lista: string; conversa: string } {
  return {
    lista: temSelecao ? "max-md:invisible flex" : "flex",
    conversa: temSelecao ? `flex ${CAMADA_DA_CONVERSA}` : "hidden md:flex",
  };
}

/** A marca que o Inbox põe na entrada do histórico: conversas abertas desde a lista. */
const MARCA_DO_INBOX = "inboxProfundidade";

/**
 * VOLTAR DESFAZ O PASSO, EM VEZ DE EMPILHAR (F2 da ADR-0006).
 *
 * Abrir a partir da lista empilha uma entrada com profundidade 1; abrir outra
 * conversa a partir dessa soma 1 (o "Transferir para outro número", o aviso de
 * número fora do ar, o j/k). Voltar anda a profundidade inteira para trás, e o
 * `popstate` devolve a lista lendo o `location` do navegador (ver o efeito
 * `aoAndarNaHistoria`, mais abaixo: o `useSearchParams` só alcança a URL nova
 * depois do RSC, e o gesto não pode esperar o servidor) — o gesto do sistema e
 * o botão "‹ Conversas" passam a concordar.
 *
 * Sem marca (deep-link, clique no aviso) voltar troca a entrada no lugar, e
 * trocar de conversa também: a pilha não cresce, e o gesto do sistema não
 * reabre a conversa que a pessoa acabou de fechar. Se a troca empilhasse, um
 * link direto X seguido de "Transferir" para Y deixaria [X, lista], e o voltar
 * do sistema reabriria X. Custo aceito: no computador, j/k depois de um link
 * direto não deixa rastro no voltar do navegador.
 *
 * Uma navegação do próprio Next (`router.push`, ex.: `PainelIniciarConversa`,
 * `ContactCard`) DESCARTA a marca — o roteador grava o próprio estado por
 * cima. A entrada nasce sem marca, o "‹" troca no lugar e a pilha fica
 * [lista, lista]: o voltar do sistema parece "não fazer nada" uma vez. É o
 * preço de não reabrir conversa, não um laço.
 *
 * O Next 16 copia o estado interno dele para dentro do objeto passado ao
 * `pushState` (`copyNextJsInternalHistoryState`), então a marca sobrevive.
 * Devolve `"pelo-historico"` quando quem troca a seleção é o `popstate`.
 */
export function navegarNoInbox(
  url: string,
  de: string | null,
  para: string | null,
): "trocou" | "pelo-historico" {
  const historia = window.history;
  const marca: unknown = (historia.state as Record<string, unknown> | null)?.[MARCA_DO_INBOX];
  const profundidade = typeof marca === "number" && marca > 0 ? marca : 0;
  if (para !== null) {
    const proxima = de === null ? 1 : profundidade > 0 ? profundidade + 1 : 0;
    if (proxima > 0) historia.pushState({ [MARCA_DO_INBOX]: proxima }, "", url);
    else historia.replaceState(null, "", url);
    return "trocou";
  }
  if (profundidade > 0) {
    historia.go(-profundidade);
    return "pelo-historico";
  }
  historia.replaceState(null, "", url);
  return "trocou";
}

/**
 * A LISTA ESCONDIDA NÃO GUARDA O FOCO. No celular a lista fica `invisible`
 * atrás da conversa, e no Safari do iPhone tocar num botão não tira o foco do
 * campo: a busca seguiria focada, com o teclado aberto, filtrando uma lista
 * que ninguém vê. Só age com a lista de fato escondida — no computador ela
 * segue visível e o foco (do teclado, inclusive) fica onde a pessoa o deixou.
 */
export function soltarFocoEscondido(lista: HTMLElement | null): void {
  const ativo = document.activeElement;
  if (!lista || !(ativo instanceof HTMLElement) || !lista.contains(ativo)) return;
  if (getComputedStyle(lista).visibility === "hidden") ativo.blur();
}

/** Onde o aparelho lembra a ordem escolhida para a Fila (`recentes` | `espera`). */
export const CHAVE_DA_ORDEM_DA_FILA = "inbox:ordem-da-fila";

/**
 * O QUE CADA ABA SIGNIFICA. Exportada porque é a definição em si — o defeito
 * que este mapa já teve (Minhas mostrando tudo que o atendente fechou) não
 * aparece em nenhuma tela até alguém reclamar, então vale prender por teste.
 */
export function tabToFilter(
  tab: InboxFiltersValue["tab"],
  automaticoDaOrg?: boolean,
): Partial<ConversationsFilters> {
  switch (tab) {
    case "unassigned":
      // A FILA PERGUNTA POR QUEM MANDA, NÃO POR STATUS.
      //
      // Antes ela pedia `assigned_to=unassigned` + os dois estados de espera. Só
      // que "sem dono e aberta" é também a conversa que o robô está atendendo
      // agora — medido na VPS em 2026-08-30, a aba dizia 83 e 47 daquelas tinham
      // o automático no comando. O atendente abria a Fila e via como trabalho
      // dele quase tudo que já estava sendo respondido.
      //
      // `comandosDaFila` é quem cruza isso com o fato org-wide: numa instalação
      // sem nenhum agente no ar, `automatico` também é "esperando gente".
      return { comando: comandosDaFila(automaticoDaOrg) };
    case "mine":
      // Sem `exclude_finished` a aba mostra tudo que o atendente JÁ atendeu —
      // `Fechar` muda o status mas não solta o dono (de propósito: quem atendeu
      // é histórico). O lugar de "minhas fechadas" é a aba Fechadas.
      return { assigned_to: "me", exclude_finished: true };
    case "closed":
      return { status: "closed" };
    case "archived":
      // O ARQUIVO É UM ESTADO SÓ ELE, não `in(terminais)`.
      //
      // `CONVERSATION_TERMINAL_STATUSES` responde outra pergunta ("o que sai do
      // fluxo vivo", usada pelo `exclude_finished` de Minhas). Reaproveitá-la
      // aqui faria a aba Arquivadas listar também as fechadas — duas abas com a
      // mesma lista e badges diferentes, que é a mentira de tela que o mapa
      // abaixo existe para impedir.
      return { status: "archived" };
    case "ai":
      // `ai_handling` é escrito por UM caminho só em produção (a volta pelo botão
      // "Devolver ao automático"), então a aba vivia mostrando 2 enquanto o robô
      // atendia 47. Agora ela pergunta a régua do MOTOR.
      return { comando: ["automatico"] };
    case "pessoal":
      // A ABA PESSOAL (#4434) INVERTE a exclusão da spec 21: a lista devolve SÓ
      // o pessoal de quem está olhando. Sem `status` de propósito — marcar um
      // contato FECHA as conversas dele (rota de marcar, efeito 6), então
      // filtrar por status deixaria a aba vazia justamente para quem acabou de
      // marcar alguém.
      return { pessoais: true };
    case "all":
      // #5619 — a aba Todas é o fluxo VIVO, não o arquivo. A conversa dada como
      // perdida e arquivada pela automação some daqui e fica em "Arquivadas"
      // (com o botão Reabrir). `exclude_finished` não serve: ele esconderia
      // também as fechadas, que continuam sendo histórico de atendimento.
      return { exclude_archived: true };
    default:
      return {};
  }
}

const FILTER_TABS: InboxTab[] = [
  "unassigned",
  "mine",
  "all",
  "closed",
  "archived",
  "ai",
  "pessoal",
];

/**
 * Lê ?filter= (G4-02, deep-link). ?filter=all é HONRADO mesmo para agent — a
 * lista volta RLS-scoped (a tab só some cosmeticamente); default: fila.
 */
function parseFilterParam(v: string | null): InboxTab {
  return v && FILTER_TABS.includes(v as InboxTab) ? (v as InboxTab) : "unassigned";
}

/**
 * A ORDEM DA FILA, na linha de «Filtros» (ver `ordenacao` em `InboxFilters`).
 * No computador vira um menu à direita de «Filtros» e «Não lidos»: os dois
 * botões não cabiam ao lado deles em 272 px. No celular seguem os dois botões
 * de antes — lá a linha é só da ordem, e o menu custaria um toque a mais.
 */
function OrdemDaFila({
  valor,
  onEscolher,
}: {
  valor: "recentes" | "espera";
  onEscolher: (ordem: "recentes" | "espera") => void;
}) {
  const t = useT();
  const opcoes = [
    ["recentes", t("Mais recentes"), ClockCounterClockwise],
    ["espera", t("Esperando há mais tempo"), Hourglass],
  ] as const;
  const escolhida = opcoes.find(([v]) => v === valor) ?? opcoes[1];
  const [, rotulo, IconeEscolhido] = escolhida;
  return (
    <>
      {/* CELULAR: os dois botões de sempre, um toque só para trocar a ordem.
          No telefone a linha é só da ordem (os filtros moram na gaveta do
          #5465), então não há o aperto do computador que pediu o menu. */}
      <div
        className="flex flex-nowrap items-center gap-1 text-xs md:hidden"
        role="group"
        aria-label={t("Ordem da fila")}
        data-testid="ordem-da-fila"
      >
        <span className="sr-only">{t("Ordem:")}</span>
        {opcoes.map(([v, texto, Icone]) => (
          <button
            key={v}
            type="button"
            aria-pressed={valor === v}
            aria-label={texto}
            title={texto}
            data-testid={`ordem-da-fila-${v}`}
            onClick={() => onEscolher(v)}
            className={cn(
              "inline-flex h-8 min-w-0 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2 transition-colors",
              "focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
              valor === v
                ? "bg-accent-soft font-medium text-accent"
                : "text-text-muted hover:bg-surface-elevated hover:text-text",
            )}
          >
            <Icone size={14} aria-hidden />
            <span className={valor === v ? undefined : "hidden @[21rem]:inline"}>{texto}</span>
          </button>
        ))}
      </div>
      {/* COMPUTADOR: um menu à direita de «Filtros» e «Não lidos». */}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            data-testid="ordem-da-fila-menu"
            aria-label={`${t("Ordem da fila")}: ${rotulo}`}
            title={rotulo}
            className="inline-flex h-8 min-w-0 items-center gap-1.5 rounded-full px-2 text-xs text-text-muted transition-colors hover:bg-surface-elevated hover:text-text focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring max-md:hidden"
          >
            {/* Na coluna de 272 px, «Filtros» e «Não lidos» deixam ~70 px: o
                texto virava «Es…». Ali fica o ÍCONE da ordem escolhida
                (ampulheta / relógio) — o nome inteiro segue no `aria-label` e
                na dica —, e o texto aparece quando a linha tem folga (a linha
                é `@container` em `InboxFilters`). */}
            <IconeEscolhido size={14} className="shrink-0 @[22rem]:hidden" aria-hidden />
            <ArrowsDownUp size={14} className="hidden shrink-0 @[22rem]:inline" aria-hidden />
            <span className="hidden truncate @[22rem]:inline">{rotulo}</span>
            <CaretDown size={11} className="shrink-0" aria-hidden />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuRadioGroup
            value={valor}
            onValueChange={(v) => onEscolher(v === "recentes" ? "recentes" : "espera")}
          >
            {opcoes.map(([v, texto, Icone]) => (
              <DropdownMenuRadioItem
                key={v}
                value={v}
                data-testid={`ordem-da-fila-menu-${v}`}
                className="text-xs"
              >
                <Icone size={14} className="mr-1.5" aria-hidden />
                {texto}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}

/**
 * O getter de `window.localStorage` LANÇA (`SecurityError`) quando o navegador
 * bloqueia o armazenamento do site. O `try` de `lerLarguras`/`gravarLarguras`
 * só protege `getItem`/`setItem`; o getter tem de ser lido aqui dentro.
 */
function armazenamentoDoNavegador(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * A LARGURA DO TRILHO DO PAINEL RECOLHIDO (issue #3004).
 *
 * Recolher o painel do contato não é só escondê-lo: a conversa recebe a largura
 * que ele ocupava. O que fica é um trilho estreito com o botão de expandir — sem
 * ele o painel sumiria sem porta de volta. É o mesmo desenho do recolher do menu
 * da esquerda (`Sidebar`, o trilho de `w-16`), só que em 44px: aqui não há
 * rótulo nem contador, só o controle.
 */
interface InboxLayoutProps {
  initialSelectedId?: string | null;
  /** Rascunho sugerido por integração (issue #1611) — `null` é o caso comum. */
  rascunho?: AvisoDeRascunho | null;
  /**
   * O painel do contato começa recolhido? Vem do cookie lido no SERVIDOR
   * (`app/app/inbox/page.tsx`), como `sidebar_collapsed` no layout da casca: é o
   * que evita o painel nascer aberto e pular para trilho depois da hidratação.
   *
   * `undefined` = a pessoa nunca escolheu (cookie ausente) — só aí a disposição
   * da extensão decide. Quem abriu ou recolheu pelo botão manda (#5977).
   */
  painelRecolhidoInicial?: boolean;
  /**
   * A disposição de layout escolhida pela organização numa extensão (#5977).
   * `null` = nenhuma (o padrão do produto). Vem do SERVIDOR (`app/app/inbox/page.tsx`)
   * pelo mesmo motivo do recolhido: o primeiro paint já nasce na disposição.
   * Não troca cor nenhuma — só a forma como as colunas da Inbox se apresentam.
   */
  layoutDeExtensao?: LayoutDeExtensao | null;
  /**
   * Quais módulos da lateral do contato aparecem, e em que ordem (#3008).
   *
   * Vem do SERVIDOR (`app/app/inbox/page.tsx` -> `carregarModulosDaLateral`),
   * pela mesma razão do recolhido acima: a preferência é da pessoa, mora no
   * metadata dela, e o primeiro paint já tem de sair com ela — ler no cliente
   * faria a lateral nascer completa e "pular" para a escolhida.
   */
  modulosDaLateral?: ModuloDaLateral[];
  /**
   * A ordem das abas e as que ficam no menu "Mais" (#3313). Vem do SERVIDOR
   * (`carregarAbasDaInbox`), pela mesma razão dos módulos acima.
   */
  abasDaInbox?: AbaDaPessoa[];
  /**
   * A organização assina as mensagens dos atendentes (#6541). Lido no SERVIDOR
   * porque a configuração da assinatura é rota de gestor — o atendente não a
   * lê — e só decide se o compositor mostra «Enviar sem assinatura».
   */
  assinaHumanos?: boolean;
  /**
   * O instante em que o SERVIDOR pintou a Inbox, em ISO (#6512).
   *
   * O primeiro render usa este relógio — não o do navegador — para o HTML do
   * servidor e a hidratação dizerem a MESMA coisa sobre a janela de 24h e o
   * "Aguardando há…". Depois de montar, a tela passa a ler o relógio de quem
   * está olhando (é ele que decide quando a janela vence) e segue atualizando
   * a cada 30 s. Ausente = uso isolado/teste, começa do relógio local.
   */
  agoraInicial?: string | null;
}

export function InboxLayout(props: InboxLayoutProps = {}) {
  const { user, activeOrg } = useAuth();
  return <InboxNoEscopo key={JSON.stringify([user.id, activeOrg?.orgId, user.support?.id, user.support?.access_mode])} {...props} />;
}

function InboxNoEscopo({
  initialSelectedId = null,
  rascunho = null,
  painelRecolhidoInicial,
  layoutDeExtensao = null,
  modulosDaLateral,
  abasDaInbox,
  assinaHumanos = false,
  agoraInicial = null,
}: InboxLayoutProps = {}) {
  const t = useT();
  const { activeOrg, user } = useAuth();
  /**
   * AS FILAS DA ORGANIZAÇÃO (#3876) — buscadas AQUI, e não na barra de filtros.
   *
   * Setores é módulo opcional (doc 213): desligado, a rota responderia 404 e o
   * pedido nem sai (`enabled`). A página já tem o `activeOrg` e vive dentro do
   * `QueryClientProvider`; a barra de filtros recebe a lista pronta e continua
   * sem consultar o servidor, como sempre foi.
   */
  const setoresLigados = (activeOrg?.modulos_ligados ?? []).includes("setores");
  const { data: filasDaOrganizacao } = useSectors(setoresLigados);
  const supportReadonly = user.support?.access_mode === "support_readonly";
  const orgId = activeOrg?.orgId ?? null;

  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const tab = parseFilterParam(searchParams.get("filter"));
  const idNaUrl = searchParams.get("id");
  /**
   * `?tag=` é o destino do link de cada linha do relatório Por etiqueta
   * (#1891): a lista nasce filtrada pelo marcador escolhido lá. Sem esta
   * leitura o link abriria o Inbox SEM filtrar nada — um link que promete
   * conversa e entrega caixa de entrada inteira.
   *
   * Uma etiqueta só: o filtro de VÁRIAS (#1886) é o da própria tela, e uma
   * query repetida aqui não teria como distinguir E de OU no seletor.
   */
  const tagNaUrl = searchParams.get("tag");

  // tab vive na URL (?filter=); os demais filtros são estado local de sessão —
  // exceto a etiqueta, que entra UMA vez, na abertura, pela URL, e o número e o
  // "Não lidos", lembrados por organização (lib/inbox/filtros-lembrados).
  const [aux, setAux] = useState<Omit<InboxFiltersValue, "tab">>({
    search: "",
    onlyUnread: false,
    onlyGroups: false,
    ...(tagNaUrl ? { tag: tagNaUrl } : {}),
  });
  // Lidos depois da hidratação: o servidor não enxerga o localStorage.
  const [orgDosFiltros, setOrgDosFiltros] = useState<string | null>(null);
  useEffect(() => {
    if (!orgId) return;
    const lembrados = lerFiltrosLembrados(armazenamentoDoNavegador(), orgId);
    setAux((atual) => ({
      ...atual,
      channel_session_id: lembrados.channel_session_id,
      onlyUnread: lembrados.onlyUnread ?? false,
    }));
    // O contexto acompanha o estado restaurado no PRÓXIMO render. Uma ref
    // marcada aqui liberaria o efeito de gravação com os filtros anteriores.
    setOrgDosFiltros(orgId);
  }, [orgId]);
  useEffect(() => {
    if (!orgId || orgDosFiltros !== orgId) return;
    gravarFiltrosLembrados(armazenamentoDoNavegador(), orgId, {
      channel_session_id: aux.channel_session_id,
      onlyUnread: aux.onlyUnread,
    });
  }, [orgId, orgDosFiltros, aux.channel_session_id, aux.onlyUnread]);
  const filterValue: InboxFiltersValue = {
    tab,
    ...aux,
    // Uma troca de organização não leva o número anterior nem à consulta.
    ...(orgDosFiltros !== orgId ? { channel_session_id: undefined, onlyUnread: false } : {}),
  };
  const setFilterValue = useCallback(
    (next: InboxFiltersValue) => {
      if (next.tab !== tab) {
        const params = new URLSearchParams(searchParams);
        params.set("filter", next.tab);
        router.replace(`${pathname}?${params.toString()}`, { scroll: false });
      }
      const { tab: _t, ...rest } = next;
      setAux(rest);
    },
    [tab, searchParams, router, pathname],
  );

  // Desliga só os AUXILIARES e mantém a aba: a aba é onde a pessoa está, e
  // limpá-la junto a tiraria do lugar sem ela ter pedido.
  const limparFiltrosAuxiliares = useCallback(() => {
    setFilterValue({ tab, search: "", onlyUnread: false, onlyGroups: false });
  }, [tab, setFilterValue]);

  const [selectedId, setSelectedId] = useState<string | null>(initialSelectedId ?? idNaUrl);
  const ultimoIdNaUrl = useRef(idNaUrl);
  const [visibleIds, setVisibleIds] = useState<string[]>([]);
  const [helpOpen, setHelpOpen] = useState(false);
  /**
   * A ficha do contato como gaveta — só abaixo do `xl`, onde ela não é coluna.
   *
   * DUAS PORTAS, UMA GAVETA (#4822): abaixo de 768px o gatilho é o botão da
   * barra do celular; entre 768 e 1279px é o botão "Ficha" do cabeçalho da
   * conversa. Acima de 1280px a ficha é a terceira coluna e nenhuma porta
   * aparece — abrir a gaveta ali duplicaria o mesmo painel na tela.
   */
  const [fichaAberta, setFichaAberta] = useState(false);
  /**
   * QUEM ABRIU A GAVETA, para o foco voltar a ele ao fechar. Sem `SheetTrigger`
   * o Radix não tem para onde devolver o foco (o `triggerRef` dele fica nulo e o
   * foco cai no `body`); com duas portas, quem sabe qual foi usada é este ref.
   */
  const portaDaFicha = useRef<HTMLElement | null>(null);
  const abrirFicha = useCallback((porta: HTMLElement) => {
    portaDaFicha.current = porta;
    setFichaAberta(true);
  }, []);
  /**
   * O PAINEL DO CONTATO RECOLHIDO (issue #3004).
   *
   * Antes só o menu da esquerda tinha como recolher; o painel do contato ficava
   * aberto sempre, e quem queria a conversa larga não tinha por onde. Aqui o
   * estado é da TELA e não do painel porque quem precisa dele é a GRADE — é ela
   * que redistribui a largura, e o painel é só quem desenha o controle.
   *
   * Nasce do cookie lido no servidor (`painelRecolhidoInicial`); o clique grava
   * pelo server action `togglePainelDoContato`, o mesmo caminho do recolher da
   * esquerda (`toggleSidebar`). O estado local dá o retorno IMEDIATO do clique —
   * sem ele o painel só reagiria depois da volta ao servidor.
   */
  const [painelRecolhido, setPainelRecolhido] = useState(
    // A escolha da PESSOA vence a da empresa: o layout da extensão só é o ponto
    // de partida de quem ainda não mexeu no botão (doc 535, opção A).
    painelRecolhidoInicial ??
      disposicaoDaTela(layoutDeExtensao, "inbox") === "inbox-em-trilho",
  );
  const alternarPainelDoContato = useCallback(() => {
    const proximo = !painelRecolhido;
    setPainelRecolhido(proximo);
    // O action recebe o estado ATUAL, como o `toggleSidebar` do menu da esquerda.
    startTransition(() => {
      void togglePainelDoContato(painelRecolhido);
    });
  }, [painelRecolhido]);
  /**
   * A busca dentro da conversa (#1793) pertence à CONVERSA em que foi aberta.
   * Guardar o id junto fecha a busca em qualquer troca — clique, atalho j/k,
   * voltar do navegador — sem que cada caminho precise lembrar de limpá-la.
   */
  const [busca, setBusca] = useState<{ conversaId: string; termo: string } | null>(null);
  const buscaAberta = busca !== null && busca.conversaId === selectedId;
  const botaoBuscaRef = useRef<HTMLButtonElement | null>(null);
  const fecharBusca = useCallback(() => {
    setBusca(null);
    botaoBuscaRef.current?.focus();
  }, []);
  /**
   * A mensagem escolhida para responder "em cima".
   *
   * Mora aqui, e não no composer, porque quem ESCOLHE é a lista de mensagens e
   * quem MOSTRA é o composer — são irmãos, e o estado comum é do pai.
   */
  const [respondendo, setRespondendo] = useState<ConversationMensagem | null>(null);
  /**
   * A mensagem escolhida para ENCAMINHAR (#2835). Irmã do `respondendo`: mora
   * aqui porque quem escolhe é o fio e quem mostra o destino é o diálogo — o
   * estado comum é do pai. `null` = diálogo fechado.
   */
  const [encaminhando, setEncaminhando] = useState<ConversationMensagem | null>(null);
  /**
   * O rascunho sugerido (#1611) vale para a conversa da URL e só enquanto ela
   * está aberta: sair dela — clique, atalho ou voltar do navegador — o descarta
   * de vez. Sem isto o texto escrito para um cliente ficava no campo do próximo,
   * já sem a faixa de origem. Ajuste de estado durante o render, o padrão do
   * React para "estado que depende de outro estado".
   */
  const [rascunhoVivo, setRascunhoVivo] = useState(rascunho);
  if (rascunhoVivo && selectedId !== rascunhoVivo.conversationId) setRascunhoVivo(null);


  /**
   * A ORG tem automático de pé? Sobe para cá porque agora é a ABA que precisa —
   * `ConversationList` e `ConversationHeader` continuam lendo o mesmo hook, e o
   * react-query dedupa: segue sendo uma requisição só.
   *
   * `undefined` enquanto carrega, e `comandosDaFila` trata isso como "assume que
   * há" — a mesma convenção da regra. Numa org SEM automático a Fila nasce menor
   * e completa quando a resposta chega; a janela é de ~200ms e o rótulo nunca
   * discorda do filtro, porque os dois usam a mesma convenção.
   */
  const { data: automaticoDaOrg, isLoading: automaticoCarregando } = useAutomaticoAtivo();
  // A ORDEM DA FILA, por aparelho. "Esperando há mais tempo" é o padrão — a
  // ordem de sempre, com a posição de cada um. "Mais recentes" é escolha da
  // pessoa (#5118): com esperas antigas acumuladas, a ordem por espera jogava o
  // contato novo para depois da primeira página e o atendente não o via. Lida
  // num efeito (nunca no `useState`), para o primeiro paint do servidor e do
  // navegador baterem.
  const [ordemDaFila, setOrdemDaFila] = useState<"recentes" | "espera">("espera");
  useEffect(() => {
    try {
      if (window.localStorage.getItem(CHAVE_DA_ORDEM_DA_FILA) === "recentes") setOrdemDaFila("recentes");
    } catch {
      // armazenamento bloqueado: fica o padrão
    }
  }, []);
  const escolherOrdemDaFila = useCallback((ordem: "recentes" | "espera") => {
    setOrdemDaFila(ordem);
    try {
      window.localStorage.setItem(CHAVE_DA_ORDEM_DA_FILA, ordem);
    } catch {
      // armazenamento bloqueado: vale só nesta visita
    }
  }, []);
  const composerRef = useRef<ComposerHandle | null>(null);
  const respostaComFoco = useRef<string | null>(null);
  // Só a Inbox desta identidade pode manter rascunhos separados por conversa.
  const rascunhosPorConversa = useRef(new Map<string, RascunhoDoComposer>());
  const [editor, setEditor] = useState<{ versao: number; id: string | null; rascunho: RascunhoDoComposer | null }>({
    versao: 0, id: null, rascunho: null,
  });

  const filters: ConversationsFilters = useMemo(
    () => ({
      ...tabToFilter(filterValue.tab, automaticoDaOrg),
      // O atendente escolhido pelo gerente. A aba Minhas já traz `assigned_to=me`,
      // e esse valor da aba vence (o seletor nem aparece ali).
      assigned_to: tabToFilter(filterValue.tab, automaticoDaOrg).assigned_to ?? filterValue.assigned_to,
      // A tela NÃO pede o que a rota recusa: o hook trata falha com
      // `showApiError`, então digitar a primeira letra de qualquer busca faria
      // piscar um erro na cara de quem digita. A regra é a MESMA que o schema
      // usa (`lib/inbox/termo-de-busca.ts`) — nunca repetida aqui.
      search: buscaValeConsulta(filterValue.search)
        ? filterValue.search
        : undefined,
      // Com busca, a lista é o bloco MENSAGENS (#6569): o contato que casou pelo
      // nome ou telefone vem à parte, em cima (`useContatosDaBusca`).
      busca_em: buscaValeConsulta(filterValue.search) ? "mensagem" : undefined,
      channel_session_id: filterValue.channel_session_id,
      // A FILA (#3876): o seletor da barra vira o mesmo `sector_id` que a rota
      // lê. Sem esta linha o controle existiria e a lista não mudaria — a
      // rotura silenciosa que o schema e a rota já documentam nas duas pontas.
      sector_id: filterValue.sector_id,
      tag: filterValue.tag,
      tagMode: filterValue.tagMode,
      unread: filterValue.onlyUnread || undefined,
      is_group: filterValue.onlyGroups || undefined,
      ...(filterValue.tab === "unassigned" ? { ordem_fila: ordemDaFila } : {}),
    }),
    [
      ordemDaFila,
      filterValue.tab,
      automaticoDaOrg,
      filterValue.assigned_to,
      filterValue.search,
      filterValue.channel_session_id,
      filterValue.sector_id,
      filterValue.tag,
      filterValue.tagMode,
      filterValue.onlyUnread,
      filterValue.onlyGroups,
    ],
  );


  /**
   * A FILA ESPERA O FATO DA ORG — E CONSULTA UMA VEZ SÓ (#2365).
   *
   * Só a aba Fila depende do fato org-wide: `comandosDaFila` devolve
   * `aguardando,automatico` numa org SEM automático (sem robô, essas conversas
   * também esperam gente) e `aguardando` numa org com. Enquanto o fato não
   * chegou, `undefined` vale "assume que há" — e era essa suposição que saía
   * como PRIMEIRA busca da lista: com o automático desligado, a resposta trocava
   * a chave e o react-query abria uma segunda query, DESCARTANDO a primeira
   * (trace do #2360: `comando=aguardando` 1091ms + `comando=aguardando,automatico`
   * 896ms, duas voltas de rede pela mesma lista).
   *
   * Segurar a Fila até o fato chegar é o preço de UMA requisição: a pergunta já
   * é feita pela tela de qualquer jeito (o `ConversationList` e o cabeçalho leem
   * o mesmo hook, deduplicado), e o esqueleto cobre a espera — nunca a caixa
   * vazia, porque `isPending` também é verdadeiro com a consulta segurada (ver
   * `ConversationList`). Nas outras abas o filtro não depende do fato e a lista
   * continua consultando na hora.
   *
   * Falha ou permissão ausente não travam a tela: aí `isLoading` é falso, a
   * consulta sai com a convenção de sempre e nada fica esperando para sempre.
   */
  const filaEsperaOFatoDaOrg = filterValue.tab === "unassigned" && automaticoCarregando;

  // We need the selected conversation object for header / composer / side panel.
  // Source it from the same query the list uses to avoid an extra request.
  const listaBruta = useConversationsRealtime(filters, orgId, !filaEsperaOFatoDaOrg);
  // O bloco CONTATOS da busca (#6569). Só consulta com busca ativa.
  const contatosBrutos = useContatosDaBusca(filters, !!orgId && !filaEsperaOFatoDaOrg);
  const conversaRef = useRef<HTMLDivElement | null>(null);
  const guardarAncora = useCallback(() => {
    const scroller = conversaRef.current?.querySelector<HTMLElement>("[data-paginas-do-historico]");
    if (!scroller || scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 120) return null;
    const topo = scroller.getBoundingClientRect().top;
    const mensagem = Array.from(scroller.querySelectorAll<HTMLElement>("[data-message-id]"))
      .find((elemento) => elemento.getBoundingClientRect().bottom > topo);
    if (!mensagem?.dataset.messageId) return null;
    return {
      id: mensagem.dataset.messageId,
      deslocamento: mensagem.getBoundingClientRect().top - topo,
      paginas: Number(scroller.dataset.paginasDoHistorico) || 1,
    };
  }, []);
  const fecharAcoes = useCallback(() => {
    if (composerRef.current?.estaEditando?.()) respostaComFoco.current = selectedId;
    setBusca(null);
    setRespondendo(null);
    setEncaminhando(null);
    setFichaAberta(false);
  }, [selectedId]);
  const recuperacao = useRecuperacaoDaConversa({
    id: selectedId, orgId, userId: user.id, lista: listaBruta.data, guardarAncora, fecharAcoes,
  });
  const { estado, linhaPermitida, podeAgir, registrarFalha } = recuperacao;
  const dadosDaLista = useMemo(() => filtrarListaProtegida(listaBruta.data, linhaPermitida),
    [listaBruta.data, linhaPermitida]);
  const listQ = { ...listaBruta, data: dadosDaLista };
  // A MESMA régua de proteção da lista vale para o bloco de contatos.
  const dadosDosContatos = useMemo(
    () => (filters.search ? filtrarListaProtegida(contatosBrutos.data, linhaPermitida) : undefined),
    [filters.search, contatosBrutos.data, linhaPermitida],
  );
  const contatosQ = { ...contatosBrutos, data: dadosDosContatos };
  /** Os dois blocos, contatos primeiro, sem repetir conversa. */
  const todasDaTela = useMemo(() => {
    const vistas = new Set<string>();
    const todas: ConversationWithContact[] = [];
    for (const c of [
      ...(dadosDosContatos?.pages.flatMap((p) => p.data) ?? []),
      ...(dadosDaLista?.pages.flatMap((p) => p.data) ?? []),
    ]) {
      if (vistas.has(c.id)) continue;
      vistas.add(c.id);
      todas.push(c);
    }
    return todas;
  }, [dadosDosContatos, dadosDaLista]);
  const recuperando = estado === "verificando" || estado === "falhou";
  const acessoEncerrado = estado === "sem-acesso" || estado === "sessao-expirada";
  if (acessoEncerrado && rascunhoVivo) setRascunhoVivo(null);
  const inList = useMemo(
    () => todasDaTela.find((c) => c.id === selectedId) ?? null,
    [todasDaTela, selectedId],
  );

  // Deep-link para conversa fora do filtro atual (ou fora do escopo do agent):
  // busca única RLS-scoped. 404/vazio ⇒ inacessível ⇒ estado vazio claro (GAP D),
  // nunca stack trace. A RLS (G4-01) é quem garante o não-vazamento.
  //
  // ⚠️ ELA NÃO ESPERA A LISTA — e a espera custava DUAS voltas de rede inteiras.
  //
  // A condição tinha um terceiro termo, `&& !listQ.isLoading`, para poupar uma
  // requisição quando a conversa fosse aparecer na lista de qualquer jeito. O
  // preço real, medido no trace do CI (run 34226618108, deep-link para uma
  // conversa FECHADA — que nenhuma aba da Fila devolve, então a busca única é a
  // única fonte do objeto):
  //
  //   46.725  GET conversations?comando=aguardando               1091ms
  //   48.275  GET conversations?comando=aguardando,automatico     896ms
  //   49.183  GET conversations/<id>                              565ms
  //   49.775  GET contacts/<id>/crm-summary                    (>1034ms)
  //
  // São QUATRO idas em série depois do documento. A lista é pedida duas vezes
  // porque a `queryKey` muda quando `useAutomaticoAtivo` responde (ver
  // `comandosDaFila`), e `isLoading` volta a ser verdadeiro na chave nova — ou
  // seja, o gate segurava a busca única até a SEGUNDA lista assentar, e só
  // então o painel do contato podia começar a carregar. O painel do contato
  // aparecia ~4,7s depois da navegação, e é assim que `encerramento-atendimento`
  // ficou intermitente: a Memória do contato chegava ~0,1–0,6s DEPOIS dos 5s da
  // asserção (o screenshot de falha, tirado logo em seguida, já a mostra).
  //
  // Sem o gate, a busca única sai na primeira leva, em paralelo com a lista, e o
  // objeto existe uma volta depois do documento em vez de três. O custo é UMA
  // requisição extra por deep-link cuja conversa acabe aparecendo na lista —
  // clicar numa conversa da lista já carregada continua sem pedir nada, porque
  // aí `inList` já a tem no primeiro render.
  const needsFetch = !!selectedId && !recuperando && !acessoEncerrado && (!inList || estado === "confirmada");
  const single = useConversation(selectedId, needsFetch, orgId ?? undefined);
  // A CONVERSA ABERTA NÃO DEPENDE DE CONTINUAR NA LISTA. A busca (250 ms depois da
  // digitação) e qualquer outro filtro trocam a lista, e a aberta pode sair dela.
  // Até a leitura por id responder não havia objeto: a tela mostrava "Selecione
  // uma conversa" e o Composer desmontava, perdendo o texto. A última cópia vista
  // na lista cobre esse intervalo. Uma recusa de acesso ou sessão a DESCARTA, em
  // vez de só escondê-la: a releitura limpa o erro e a traria de volta à tela.
  const [ultimaVista, setUltimaVista] = useState<ConversationWithContact | null>(null);
  const aGuardar = acessoEncerrado || leituraRecusada(single.error) ? null : inList ?? ultimaVista;
  if (aGuardar !== ultimaVista) setUltimaVista(aGuardar);
  const copiaDaAberta = ultimaVista?.id === selectedId ? ultimaVista : null;
  // A releitura recusada mantém em `data` a última leitura boa: ela também não vale.
  const lidaPorId = leituraRecusada(single.error) ? null : single.data;
  const selectedConversation: ConversationWithContact | null = recuperando || acessoEncerrado
    ? null
    : estado === "confirmada" ? single.data ?? null : inList ?? lidaPorId ?? copiaDaAberta;
  useEffect(() => {
    if (estado === "confirmada" && single.error) registrarFalha(single.error);
  }, [estado, single.error, registrarFalha]);
  const conversaDoComposer = selectedConversation?.id ?? (recuperando ? selectedId : null);
  const trocarSelecao = useCallback((proxima: string | null) => {
    if (proxima === selectedId) return;
    // O rascunho é DA conversa, em TODA troca, como no WhatsApp: o que foi
    // digitado fica guardado onde foi digitado e o campo da próxima abre com o
    // rascunho dela (ou vazio). Antes isso só valia numa rodada de reconexão
    // (#4508), e na navegação comum o MESMO editor seguia montado: o texto
    // escrito para um contato ficava pronto para sair para o seguinte.
    const rascunho = composerRef.current?.guardarRascunho?.();
    if (selectedId && rascunho && !acessoEncerrado &&
      (rascunho.texto || rascunho.arquivos.length || rascunho.modo === "note" || rascunho.sugestaoUsada)) {
      rascunhosPorConversa.current.set(selectedId, rascunho);
    }
    const guardado = proxima ? rascunhosPorConversa.current.get(proxima) ?? null : null;
    // O editor passa a ser dono do rascunho restaurado.
    if (proxima) rascunhosPorConversa.current.delete(proxima);
    setEditor((anterior) => ({ versao: anterior.versao + 1, id: proxima, rascunho: guardado }));
    setSelectedId(proxima);
    setRespondendo(null);
    setEncaminhando(null);
  }, [selectedId, acessoEncerrado]);

  /**
   * O GESTO DO SISTEMA NÃO ESPERA O SERVIDOR (#5619, medido no e2e A-5).
   *
   * `idNaUrl` vem de `useSearchParams()`, e o Next aplica a troca de URL do
   * `popstate` numa TRANSIÇÃO: até o RSC da rota chegar, o valor conhecido pelo
   * componente continua o ANTIGO. Medido no CI do #5619: depois do gesto de
   * voltar, a conversa seguia aberta (a lista fica `max-md:invisible` enquanto
   * há `selectedId`) até o servidor responder — e o e2e `atender-pelo-celular`
   * A-5, que é a guarda do gesto, reprovou com a linha "hidden" e
   * `aria-current="true"` por 5s. Numa máquina com o RSC lento isso é a pessoa
   * voltando e ficando presa na conversa.
   *
   * O `location` do navegador, esse, já está CERTO no instante do `popstate` —
   * é ele que a barra de endereço mostra. Ler dali devolve a lista no GESTO, sem
   * depender de o Next ter processado a volta. Vale para a frente também
   * (`popstate` cobre as duas direções): quem lê é sempre a URL de destino.
   */
  const trocarSelecaoRef = useRef(trocarSelecao);
  useEffect(() => {
    trocarSelecaoRef.current = trocarSelecao;
  }, [trocarSelecao]);
  useEffect(() => {
    const aoAndarNaHistoria = () => {
      const id = new URL(window.location.href).searchParams.get("id");
      if (ultimoIdNaUrl.current === id) return;
      // Marca ANTES de trocar: o efeito abaixo, que roda quando o `searchParams`
      // alcança a mesma URL, encontra a marca e não repete a troca.
      ultimoIdNaUrl.current = id;
      trocarSelecaoRef.current(id);
    };
    window.addEventListener("popstate", aoAndarNaHistoria);
    return () => window.removeEventListener("popstate", aoAndarNaHistoria);
  }, []);

  useEffect(() => {
    if (ultimoIdNaUrl.current === idNaUrl) return;
    ultimoIdNaUrl.current = idNaUrl;
    // Pelo REF, e não pela identidade de `trocarSelecao`: esta função nasce de
    // novo a cada `selectedId`, e com ela na lista de dependências o efeito
    // rodaria de novo carregando o `idNaUrl` AINDA velho — reabrindo a conversa
    // que o `popstate` acabou de fechar.
    trocarSelecaoRef.current(idNaUrl);
  }, [idNaUrl]);

  useLayoutEffect(() => {
    if (estado === "sessao-expirada") rascunhosPorConversa.current.clear();
    else if (estado === "sem-acesso" && selectedId) rascunhosPorConversa.current.delete(selectedId);
  }, [estado, selectedId]);
  useEffect(() => {
    if (!editor.rascunho || (editor.id !== conversaDoComposer && !acessoEncerrado)) return;
    setEditor((atual) => atual === editor ? { ...atual, rascunho: null } : atual);
  }, [editor, conversaDoComposer, acessoEncerrado]);

  useLayoutEffect(() => {
    if (respostaComFoco.current !== selectedId || acessoEncerrado) {
      respostaComFoco.current = null;
    } else if (estado === "confirmada" && selectedConversation) {
      respostaComFoco.current = null;
      if (document.activeElement === document.body) composerRef.current?.focus();
    }
  }, [estado, selectedConversation, selectedId, acessoEncerrado]);
  const participantes = useParticipantesDaConversa(selectedConversation?.id ?? "");
  const participaDoAtendimento = participantes.data?.some((p) => p.user_id === user.id) === true;
  const selectionNotFound =
    estado === "sem-acesso" || (needsFetch && !single.isPending && !single.data && isNotFound(single.error));
  /**
   * O PUSH DE OUTRA EMPRESA (#5886): antes de acusar "fora do seu acesso", a
   * tela pergunta se a conversa é de outra organização da qual a pessoa é
   * membro — e, sendo, a empresa ativa troca (o mesmo caminho do seletor) e a
   * página recarrega no mesmo link. A mensagem de erro fica só para quem
   * realmente não é membro.
   */
  const trocandoDeOrganizacao = useTrocaDeOrganizacaoDaConversa(selectionNotFound ? selectedId : null);

  const colunas = colunasDoCelular(Boolean(selectedId) || estado === "sessao-expirada");
  // O teclado do celular, medido só com conversa aberta (ver `colunasDoCelular`).
  const tecladoAberto = useAlturaVisivel(conversaRef, Boolean(selectedId));
  const listaRef = useRef<HTMLDivElement | null>(null);
  // Depois de pintar: só então a lista já está `invisible` (ver `soltarFocoEscondido`).
  useEffect(() => {
    if (selectedId) soltarFocoEscondido(listaRef.current);
  }, [selectedId]);

  const claim = useClaimConversation();
  const close = useCloseConversation();
  // Encaminhar (#2835): o gesto que abre a escolha do destino. A execução vira
  // um POST que reusa o caminho de envio do Inbox (ver o hook).
  const encaminhar = useEncaminharMensagem();
  // As conversas já carregadas são o universo de destinos — sem busca nova.
  const conversasDaLista = todasDaTela;

  // LOTE (#2484, F1): a seleção múltipla e a barra de ações da Inbox. A
  // permissão de ESCRITA continua sendo a do `usePermission` — quem tem
  // `inbox.reply` pode marcar e agir em lote; para o `viewer` a seleção nem
  // aparece. (A rota ainda valida por conta própria: este portão é de tela,
  // a fonte da regra é a API.)
  const podeAgirEmLote = usePermission("inbox.reply");
  // O mesmo critério da rota `usable-for-rag` (#3006), como no CRMSidePanel.
  const podeMarcarExemplo =
    (user.is_platform_admin && !user.support) || roleAtLeast(activeOrg?.role, "agent");
  const selecao = useSelecaoEmLote();
  const lote = useBulkConversations();
  // O "Etiquetar" do lote age no CONTATO de cada conversa marcada (a etiqueta
  // que a linha mostra é a dele), sem repetir quem tem mais de uma conversa.
  const contatosDoLote = [
    ...new Set(
      conversasDaLista
        .filter((c) => selecao.selecionados.has(c.id) && podeAgir(c.id))
        .map((c) => c.contact_id)
        .filter((id): id is string => Boolean(id)),
    ),
  ];

  const rodarLote = useCallback(
    (action: AcaoEmLote, toUserId?: string, reason?: string) => {
      const ids = Array.from(selecao.selecionados).filter(podeAgir);
      if (ids.length === 0) return;
      lote.mutate(
        { ids, action, to_user_id: toUserId, reason },
        {
          // A seleção é limpa depois do lote, aconteça o que acontecer:
          // manter marcadas as conversas recusadas (de outra organização,
          // inexistentes) deixaria a barra no lugar mensageando um lote que
          // não existe mais.
          onSuccess: () => selecao.limpar(),
        },
      );
    },
    [lote, selecao, podeAgir],
  );

  // A leitura da conversa aberta é do upstream e fica: sem ela o contador de
  // não-lidas nunca zera para quem abre a conversa.
  useMarkAsRead(
    selectedConversation?.id ?? null,
    selectedConversation?.unread_count_for_assignee ?? 0,
  );

  // Aceita `null`: é o VOLTAR do celular, que limpa a seleção e devolve a lista.
  // É um SUPERCONJUNTO do `handleSelect` do upstream — o tipo dele não aceita
  // `null`, e sem isso o botão de voltar não teria o que chamar.
  //
  const handleSelect = useCallback((id: string | null) => {
    // A main barra a linha fora do que a recuperação liberou (linhaPermitida):
    // sem esse portão, clicar numa conversa de outra organização a abriria.
    if (id === selectedId || (id && !linhaPermitida(id))) return;
    // Sem isto, escolher "responder" numa conversa e trocar para outra levaria
    // a citação junto — e a resposta sairia citando mensagem de outro cliente.
    setRespondendo(null);
    // O mesmo vale para o encaminhamento: o destino não pode sobreviver à
    // troca de conversa.
    setEncaminhando(null);
    // ─── ABRIR JÁ NO TRECHO ENCONTRADO (#1355) ────────────────────────────
    //
    // Quando a linha veio de um casamento no TEXTO de uma mensagem, o fio abre
    // com a busca do #1793 no mesmo termo: ela destaca as ocorrências e rola até
    // a primeira. É o mais perto de "abrir na mensagem" que o fio suporta sem
    // paginar em torno de uma mensagem — ele só conhece as páginas carregadas —,
    // e o termo continua valendo quando as antigas forem carregadas.
    if (id && filters.search) {
      const daBusca = conversasDaLista.find((c) => c.id === id)?.busca_em_mensagem;
      if (daBusca) setBusca({ conversaId: id, termo: filters.search });
    }
    // ?id= é o formato já usado pelos atalhos do CRM. A History API mantém a
    // seleção instantânea sem pedir um novo Server Component a cada clique.
    const params = new URLSearchParams(searchParams.toString());
    if (id) params.set("id", id);
    else params.delete("id");
    // O ?rascunho= é da conversa que ficou para trás (ver `rascunhoVivo`).
    params.delete("rascunho");
    const query = params.toString();
    // Voltar pela história deixa a troca para o `popstate` (efeito de `idNaUrl`).
    if (navegarNoInbox(query ? `${pathname}?${query}` : pathname, selectedId, id) === "trocou") {
      // A URL já é a de `id`: a marca acompanha, sem esperar o `useSearchParams`
      // (que só alcança numa transição). Sem isto, voltar logo depois de abrir
      // achava a marca ainda `null`, igual ao destino, e o `popstate` saía sem
      // fechar — a conversa ficava presa com a URL da lista (e2e A-3/A-5).
      ultimoIdNaUrl.current = id;
      trocarSelecao(id);
    }
  }, [selectedId, searchParams, pathname, linhaPermitida, trocarSelecao, conversasDaLista, filters.search]);
  const handleVisibleChange = useCallback((ids: string[]) => setVisibleIds(ids), []);
  const marcarLeitura = useCallback(
    (id: string, naoLida: boolean) => {
      // A conversa aberta é marcada como lida sozinha (`useMarkAsRead`): sem
      // fechá-la, o "não lida" duraria um segundo e meio.
      if (naoLida && id === selectedId) handleSelect(null);
      lote.mutate({ ids: [id], action: naoLida ? "mark-unread" : "mark-read" });
    },
    [lote, selectedId, handleSelect],
  );
  const handleFocusReply = useCallback(() => composerRef.current?.focus(), []);
  const handleClaim = useCallback(() => {
    if (!selectedConversation) return;
    claim.mutate({
      conversation_id: selectedConversation.id,
      expected_assignee: selectedConversation.assigned_to_user_id,
    });
  }, [claim, selectedConversation]);
  const handleClose = useCallback(() => {
    if (!selectedConversation) return;
    close.mutate({ conversation_id: selectedConversation.id });
  }, [close, selectedConversation]);

  // A janela vence SOZINHA com a aba aberta. Sem este relógio, quem deixa o
  // inbox aberto a tarde inteira seguiria com o composer liberado numa conversa
  // que já venceu — e o bloqueio só apareceria no próximo recarregamento.
  // #6512: o primeiro render usa o instante do servidor (`agoraInicial`) e só
  // depois de hidratar passa a ler o relógio do navegador — antes,
  // `useState(() => new Date())` punha a hora do cliente no HTML hidratado e o
  // React recuperava a árvore (#418) quando a distância mudava de faixa.
  const agoraJanela = useAgoraDaTela(agoraInicial);

  // A janela de 24h fecha o composer, e o motivo DIZ há quanto tempo fechou.
  //
  // Antes disto o texto livre saía, o CRM marcava `failed` e o operador via um
  // `131047` — descobrindo a regra pelo erro, uma mensagem por vez. Barrar aqui
  // é o pedido explícito do dono: se não dá para enviar, que não deixe tentar.
  //
  // Reusa o `blockedReason` que já existe (contato bloqueado/anonimizado) em vez
  // de um segundo mecanismo de bloqueio: dois caminhos para desabilitar o mesmo
  // composer divergem, e o segundo esquece de cobrir o áudio ou o anexo.
  //
  // A conta inteira (janela, contato, suporte, trava até assumir, microfone,
  // menção) mora em `lib/inbox/travas-do-composer.ts`: o chat flutuante do funil
  // monta o MESMO compositor e chama a MESMA função — uma cópia aqui e outra lá
  // seria o funil deixando sair o que o Inbox barra.
  const travas = travasDoComposer(selectedConversation, {
    agora: agoraJanela,
    t,
    usuarioId: user.id,
    suporteSomenteLeitura: supportReadonly,
    bloquearAteAssumir: activeOrg?.interface_settings?.bloquearAteAssumir,
    participaDoAtendimento,
  });
  // Os textos moram em lib/inbox/motivo-do-envio-bloqueado.ts: o "Enviar link"
  // da videochamada desabilita na mesma conversa e mostra o MESMO motivo.
  const motivoDaJanela = travas.janelaFechada;

  /* ─── DIVISÓRIAS ARRASTÁVEIS (#2579) ────────────────────────────────────
   *
   * A largura das colunas nasceu fixa no CSS (linha do `grid-cols` abaixo) e
   * era a única reclamação de quem usava o Inbox num monitor grande: conversa
   * gigante, lista e ficha cortadas, sem como ajustar. Aqui o CSS continua
   * sendo o PADRÃO — quem nunca arrastou vê exatamente a mesma grade de antes,
   * pintada pelo servidor, sem esperar JavaScript — e a largura ajustada entra
   * por cima como `gridTemplateColumns` inline, só depois da montagem.
   *
   * A regra (limites 240–520 / 260–560, piso de conversa de 420, memória por
   * faixa, teclado) mora em `lib/inbox/larguras-do-inbox.ts`, não aqui: este
   * arquivo posiciona a alça e chama a função; aquilo é o que o teste prende.
   *
   * `faixa` é `null` até o efeito rodar (e sempre, no servidor e abaixo do
   * `md`) — é o que garante primeiro render idêntico ao do servidor: sem
   * divisória nenhuma e sem estilo nenhum na grade. No celular nada muda.
   */
  const gradeRef = useRef<HTMLDivElement | null>(null);
  const [faixa, setFaixa] = useState<Faixa | null>(null);
  const [larguras, setLarguras] = useState<LargurasDoInbox | null>(null);
  // Espelho do estado para o fim do arraste (pointerup) persistir o valor mais
  // recente sem depender de um render que ainda não aconteceu.
  const largurasRef = useRef<LargurasDoInbox | null>(null);

  const aplicarLarguras = useCallback((proximas: LargurasDoInbox | null) => {
    largurasRef.current = proximas;
    setLarguras(proximas);
  }, []);

  /**
   * A FICHA OCUPA ESPAÇO AGORA? (issue #3046)
   *
   * A GRADE já distingue os dois estados — recolhida, a terceira trilha vira o
   * TRILHO de 44px (`LARGURA_DO_TRILHO_DO_PAINEL`), não a largura da ficha. A
   * regra de larguras, porém, não sabia disso: `resolverLarguras` recebia
   * `temFicha: faixa.temFicha` e continuava apertando o teto da lista como se a
   * ficha estivesse ABERTA. Com o painel recolhido a conversa ganhava largura,
   * mas o arrasto da lista não aproveitava NADA do espaço liberado.
   *
   * Aqui a ficha só "ocupa" quando existe coluna de ficha E ela não está
   * recolhida. É a escolha (a) do caminho medido: o divisor passa a consultar o
   * estado REAL do painel. Com o painel ABERTO o valor é exatamente o de hoje
   * (`faixa.temFicha`), então nada muda; recolhido, o teto da lista sobe — e
   * quem continua limitando é o piso da conversa (`CONVERSA_MINIMA`), nunca a
   * invasão da conversa.
   *
   * Medição que sustenta não contabilizar o trilho: na faixa `xl`/`2xl` (onde a
   * ficha existe) o container tem no mínimo ~992px (1280 da viewport menos a
   * navegação e o padding). Sem ficha o teto da lista vira
   * `min(520, container - 420)` = 520, e a conversa real fica
   * `992 - 520 - 44 (trilho) = 428px`, acima do piso de 420. Ou seja, nos dois
   * extremos possíveis da faixa o trilho NÃO chega a apertar a conversa abaixo
   * do piso — o teto próprio da lista (520) morde antes.
   */
  const fichaOcupaEspaco = faixa?.temFicha === true && !painelRecolhido;

  useEffect(() => {
    const medir = () => setFaixa(faixaDaLargura(window.innerWidth));
    medir();
    window.addEventListener("resize", medir);
    return () => window.removeEventListener("resize", medir);
  }, []);

  // Trocar de faixa (ou montar) retoma a largura SALVA DAQUELA faixa e já a
  // resolve contra a largura real da grade: a mesma chave `xl` cobre 1280–1535
  // e o piso da conversa tem de caber nos dois extremos. Sem nada salvo,
  // `null` = padrão do CSS, e a grade nem fica sabendo disto.
  //
  // `fichaOcupaEspaco` entra nas deps porque recolher/abrir o painel (#3046)
  // muda o teto da lista: a largura salva pode ter sido esticada com o painel
  // RECOLHIDO e, ao reabrir, o teto volta a valer — quem limita é o
  // `resolverLarguras`, nunca a chave de storage. Sem re-resolver aqui, o valor
  // grande salvo seria aplicado cru ao reabrir e roubaria a conversa.
  useEffect(() => {
    if (!faixa) {
      aplicarLarguras(null);
      return;
    }
    const grade = gradeRef.current;
    const largura = grade ? grade.getBoundingClientRect().width : 0;
    const salvas = lerLarguras(armazenamentoDoNavegador(), faixa.id);
    aplicarLarguras(
      salvas
        ? resolverLarguras({ ...salvas, larguraContainer: largura, temFicha: fichaOcupaEspaco })
        : null,
    );
  }, [faixa, fichaOcupaEspaco, aplicarLarguras]);

  /** O que vale AGORA na tela: o ajuste salvo, ou o padrão da faixa. */
  const efetivas: LargurasDoInbox | null = larguras ?? (faixa ? largurasPadrao(faixa) : null);

  const estiloDaGrade: CSSProperties | undefined =
    faixa && larguras
      ? {
          // A regra das trilhas mora em `hierarquia-da-inbox.ts` (#5472):
          // recolhido, a ficha sai da conta e o trilho do painel entra no lugar
          // dela. A largura AJUSTADA da ficha não se perde — ela volta inteira
          // quando o painel reabre.
          gridTemplateColumns: gradeDoDesktop(larguras, {
            temFicha: faixa.temFicha,
            painelRecolhido,
          }),
        }
      : undefined;

  const larguraDaGrade = (): number => {
    const grade = gradeRef.current;
    return grade ? grade.getBoundingClientRect().width : 0;
  };

  const arrastar = (coluna: "lista" | "ficha", evento: ReactPointerEvent<HTMLSpanElement>) => {
    if (evento.button !== 0 || !faixa || !efetivas) return;
    const grade = gradeRef.current;
    if (!grade) return;
    // A medida é uma SÓ, lida no início do arraste: a grade não muda de
    // tamanho enquanto o ponteiro anda, e remediá-la a cada move faria o
    // alvo tremer contra o próprio valor que o usuário está arrastando.
    const retangulo = grade.getBoundingClientRect();
    evento.preventDefault();
    evento.stopPropagation();
    evento.currentTarget.setPointerCapture?.(evento.pointerId);
    const base = largurasRef.current ?? efetivas;
    // O recolhido do painel entra AQUI também (#3046): é o mesmo teto da lista
    // que a resolução inicial usa, e o arrasto não pode discordar da tela.
    const temFicha = fichaOcupaEspaco;
    const faixaAtual = faixa;

    const aoMover = (movimento: PointerEvent) => {
      const pedido =
        coluna === "lista"
          ? { ...base, lista: movimento.clientX - retangulo.left }
          : { ...base, ficha: retangulo.right - movimento.clientX };
      aplicarLarguras(
        resolverLarguras({ ...pedido, larguraContainer: retangulo.width, temFicha }),
      );
    };
    const aoSoltar = () => {
      window.removeEventListener("pointermove", aoMover);
      window.removeEventListener("pointerup", aoSoltar);
      gravarLarguras(armazenamentoDoNavegador(), faixaAtual.id, largurasRef.current);
    };
    window.addEventListener("pointermove", aoMover);
    window.addEventListener("pointerup", aoSoltar);
  };

  const teclarNaDivisoria = (
    coluna: "lista" | "ficha",
    evento: ReactKeyboardEvent<HTMLSpanElement>,
  ) => {
    if (!faixa || !efetivas) return;
    const proximo = moverPorSeta(coluna, (largurasRef.current ?? efetivas)[coluna], evento.key);
    if (proximo === null) return;
    evento.preventDefault();
    const base = { ...(largurasRef.current ?? efetivas), [coluna]: proximo };
    aplicarLarguras(
      resolverLarguras({ ...base, larguraContainer: larguraDaGrade(), temFicha: fichaOcupaEspaco }),
    );
    gravarLarguras(armazenamentoDoNavegador(), faixa.id, largurasRef.current);
  };

  /** Duplo clique na divisória: apaga a memória da faixa e volta ao CSS. */
  const restaurarPadrao = useCallback(() => {
    if (!faixa) return;
    gravarLarguras(armazenamentoDoNavegador(), faixa.id, null);
    aplicarLarguras(null);
  }, [faixa, aplicarLarguras]);

  // Altura da grade: a conta desconta TUDO que fica acima e abaixo dela.
  //   --faixas-de-cima  as faixas do topo (canal caído etc., `FaixasDeCima`)
  //   3.5rem            TopBar (`h-14`, em components/shell/TopBar.tsx)
  //   2 * --space-6     padding do <main> do AppShell (`p-6`, em cima e embaixo)
  //
  // Com `100vh-3.5rem` o padding ficava de fora e a grade media 48px a MAIS que a
  // tela. Quem pagava a diferença era o composer, que fica no rodapé: nascia
  // parcialmente abaixo da borda, atrapalhando justo na hora de escrever.
  //
  // As duas parcelas NÃO estão na mesma unidade, e por isso o padding entra pelo
  // token e não como `3rem`: o `@theme inline` de `app/globals.css` remapeia a
  // escala de spacing para `var(--space-N)` — `--space-6` é `24px` LITERAL —, mas
  // não remapeia o `14`, que o Tailwind 4 calcula pelo multiplicador `--spacing`
  // e segue sendo `3.5rem` de verdade. (Até o Tailwind 4 quem remapeava era o
  // `tailwind.config.ts`; o arquivo não existe mais, o efeito é o mesmo.)
  // Escrever a soma como
  // `6.5rem` só acerta enquanto a raiz for 16px; com acessibilidade de fonte maior
  // ou menor o composer sai da tela de novo. Pelo token, a conta se auto-corrige
  // se a escala de espaçamento mudar.
  //
  // `dvh` em vez de `vh` porque no celular a `vh` ignora a barra do navegador — o
  // mesmo corte, só que pior e mudando conforme se rola a página.

  // TRÊS COLUNAS QUE CABEM — medido, não estimado.
  //
  // O `xl` do Tailwind dispara em 1280px, e era ali que a terceira coluna
  // nascia: no ponto exato em que não havia espaço para ela. Com a barra de
  // navegação (240px) sobram 1040px, e o grid pedia 300 + 707 + 320 = 1327 —
  // o painel de CRM ficava 311px FORA da viewport, alcançável só rolando o
  // `main` de lado, que ninguém faz. Em 1280 o atendente simplesmente não via
  // contexto nenhum do cliente.
  //
  // Os 707px eram o `min-content` do `ConversationHeader` (a barra de ações
  // era `shrink-0`), e `1fr` é `minmax(auto, 1fr)`: não encolhe abaixo disso.
  // Consertado o header, o `1fr` volta a encolher sozinho — `minmax(0,1fr)`
  // foi medido aqui e não mudou um pixel, então não entrou.
  //
  // Duas faixas em vez de uma: compacta onde aperta, generosa onde há espaço.
  // Em 1280 isso dá 424px de conversa em vez de 372 — 54px de folga sobre o
  // piso do composer (370px), em vez dos 2px que a versão de uma faixa só
  // deixava. Margem de 2px não é margem, é sorte.
  return (
    <OpenConversationProvider conversationId={selectedId}>
    {/* #5469: a cor de cada número nasce UMA vez por tela (aqui) e desce por
        contexto para a lista, o cabeçalho e os filtros. */}
    <CoresDosCanaisProvider>
    <div
      ref={gradeRef}
      className={cn(
        "grid relative h-[calc(100dvh-var(--faixas-de-cima,0px)-3.5rem-var(--space-6)-max(var(--space-6),var(--rodape-ocupado,0px)))] w-full grid-cols-1 md:grid-cols-[300px_1fr]",
        // Recolhido (issue #3004), a terceira trilha vira o trilho estreito do
        // botão de expandir e a conversa fica com o que era da ficha. Duas
        // listas em vez de uma classe com valor em variável: o Tailwind precisa
        // do literal para gerar o CSS.
        painelRecolhido
          ? "xl:grid-cols-[272px_1fr_2.75rem] 2xl:grid-cols-[300px_1fr_2.75rem]"
          : "xl:grid-cols-[272px_1fr_296px] 2xl:grid-cols-[300px_1fr_320px]",
      )}
      style={estiloDaGrade}
      /*
       * O ESTADO DO TEMPO REAL, LEGÍVEL DE FORA — mesmo par que o dossiê do lead
       * já publica (`LeadDossier`), e pela mesma razão: quando a entrega morre,
       * nenhuma tela avisa. Foi o único achado que atravessou o dia intacto
       * quando o realtime quebrou pela primeira vez, e voltou a morder agora.
       *
       * `divergencias` é o que a rede de segurança contou: refetch trouxe estado
       * novo que o canal NÃO tinha entregue. Zero com o canal vivo; subindo é a
       * assinatura de canal que assina e não entrega — o defeito que não grita.
       *
       * ⚠️ `data-realtime-status` vem do STATUS do canal, não de um objeto que
       * existe sempre. A primeira versão desta linha derivava o valor de
       * `listQ.seguranca`, que nunca é nulo — ela diria `ativo` inclusive com o
       * canal morto. Controle decorativo é pior que controle nenhum: mente com
       * cara de instrumento.
       *
       * Atributo de dado e não texto na tela de propósito: quem lê isto é o
       * teste e quem depura, não o atendente. Pôr um aviso permanente na cara de
       * quem atende seria ruído; esconder o sinal do todo é o que custou o dia.
       */
      data-realtime-status={listQ.realtimeStatus}
      data-refetch-divergencias={listQ.seguranca?.divergencias ?? 0}
      data-layout-de-extensao={disposicaoDaTela(layoutDeExtensao, "inbox") ?? undefined}
    >
      {/*
        NO CELULAR, UMA COISA POR VEZ.

        Antes as duas colunas caíam empilhadas em `grid-cols-1`: a lista inteira
        primeiro e a conversa DEPOIS dela. Para responder era preciso rolar a
        lista toda até o fim, e o composer ficava fora da tela — que é o
        "incômodo" relatado por quem atende do telefone.

        Sem media query em JavaScript de propósito: `useMediaQuery` decide DEPOIS
        da hidratação, então a primeira pintura mostra o layout errado e pisca. A
        classe condicional é resolvida pelo CSS, na primeira pintura, e some no
        `md` — onde as duas colunas cabem juntas e a regra não se aplica.
      */}
      <ColunaDaInbox
        ref={listaRef}
        coluna="lista"
        className={cn(
          /* A reserva do botão flutuante "Nova conversa" (#5465) mora DENTRO
             da rolagem (ConversationList), no fim do conteúdo. Aqui ela virava
             uma faixa fixa em branco acima da barra de baixo (#5583). */
          "h-full min-h-0 flex-col border-r border-border md:flex",
          colunas.lista,
        )}
      >
        {/* CELULAR DEITADO (altura curta): o cabeçalho da lista rola dentro de
            ~45% da altura, para a lista de conversas continuar à vista. Em
            tela alta a regra não existe — nada muda no computador nem no
            celular em pé.

            Em CSS e não em JS (`useMediaQuery` decidiria depois da hidratação
            e pisaria a altura antes de acertar): a régua é a mesma do
            cabeçalho da conversa, `(max-height: 600px) and (pointer: coarse)`.
            Com ponteiro fino (notebook de janela baixa) nada muda. */}
        <div className="shrink-0 [@media(max-height:600px)_and_(pointer:coarse)]:max-h-[45%] [@media(max-height:600px)_and_(pointer:coarse)]:overflow-y-auto">
        <InboxFilters
          acaoDaBusca={<BotaoIniciarConversa />}
          value={filterValue}
          onChange={setFilterValue}
          filas={filasDaOrganizacao?.data ?? []}
          abasIniciais={abasDaInbox}
          ordenacao={
            filterValue.tab === "unassigned" ? (
              <OrdemDaFila valor={ordemDaFila} onEscolher={escolherOrdemDaFila} />
            ) : undefined
          }
        />
        {/* #6216: a lista tira as conversas de canal pausado, e é aqui que ela diz isso. */}
        <AvisoDeCanalPausado />
        {podeAgirEmLote && (
          <BarraDeAcoesEmLote
            quantidade={selecao.quantidade}
            pendente={lote.isPending}
            onFechar={() => rodarLote("close")}
            onArquivar={() => rodarLote("archive")}
            onMarcarComoLida={() => rodarLote("mark-read")}
            onPausarIa={() => rodarLote("pause-ai")}
            onDevolverAoAutomatico={() => rodarLote("reactivate-bot")}
            onTransferir={(toUserId, reason) => rodarLote("transfer", toUserId, reason)}
            onLimpar={selecao.limpar}
            etiquetar={
              <EtiquetarConversasEmLote
                contatos={contatosDoLote}
                orgId={activeOrg?.orgId ?? null}
                pendente={lote.isPending}
                onFeito={selecao.limpar}
              />
            }
          />
        )}
        </div>
        <div className="min-h-0 flex-1 overflow-hidden">
          <ConversationList
            listQuery={listQ}
            contatosDaBusca={filters.search ? contatosQ : undefined}
            filters={filters}
            agora={agoraJanela}
            selectedId={selectedId}
            onSelect={handleSelect}
            onVisibleChange={handleVisibleChange}
            podeAgirNaLinha={podeAgir}
            onLimparFiltros={limparFiltrosAuxiliares}
            selecionados={selecao.selecionados}
            onAlternarSelecao={podeAgirEmLote ? selecao.alternar : undefined}
            // Toque longo no cartão (#5589): entra no modo seleção já marcando
            // a conversa tocada. Não desmarca ao repetir o gesto numa linha que
            // já está marcada — o toque longo é porta de ENTRADA, não alternador.
            onToqueLongoSelecao={
              podeAgirEmLote
                ? (id) => {
                    if (!selecao.selecionados.has(id)) selecao.alternar(id);
                  }
                : undefined
            }
            onSelecionarTodosVisiveis={
              podeAgirEmLote
                ? () =>
                    selecao.selecionarTodos(
                      todasDaTela.map((c) => c.id).filter(podeAgir),
                    )
                : undefined
            }
            podeMarcarExemplo={podeMarcarExemplo}
            onMarcarLeitura={podeAgirEmLote ? marcarLeitura : undefined}
          />
        </div>
      </ColunaDaInbox>

      {/*
        AS DUAS COLUNAS DECIDEM PELO MESMO DADO — `selectedId`, não o objeto.

        A da lista some quando há `selectedId`; se esta aparecesse só quando a
        conversa já está CARREGADA, a janela entre as duas coisas não mostra
        nenhuma das colunas. No celular isso é a tela em branco, e ela tem dois
        casos reais: o instante do deep-link `/inbox/<id>`, enquanto a busca
        única ainda responde; e o estado permanente de conversa fora do acesso,
        cuja mensagem ("Conversa não encontrada") é justamente o que ficava
        escondido — deixando o dono numa tela vazia, sem sequer o botão de
        voltar, porque ele morava dentro do ramo da conversa carregada.
      */}
      <ColunaDaInbox
        ref={conversaRef}
        coluna="conversa"
        data-teclado-aberto={tecladoAberto ? "" : undefined}
        /* `h-full min-h-0 min-w-0` fica escrito AQUI, e não só no
           `ColunaDaInbox` (#5472): é a coluna que o #1802 aponta, e a régua de
           `tests/unit/inbox-texto-longo-nao-empurra-a-coluna.test.ts` lê este
           arquivo. `cn`/`twMerge` descarta a repetição com a base do
           componente — o DOM sai com a classe uma vez só. */
        className={cn("h-full min-h-0 min-w-0 flex-col md:flex group/conversa", colunas.conversa)}
      >
        {/*
          A barra do celular vive FORA do ramo da conversa carregada: o caminho
          de volta tem de existir inclusive quando não há o que mostrar — é aí
          que ele é a única saída. A porta da ficha, essa sim, depende da
          conversa, e só aparece quando há uma.
        */}
        {selectedId && (
          <div className="flex items-center gap-1 border-b border-border px-1 py-1 md:hidden">
            <Button
              variant="ghost"
              size="sm"
              className="gap-1 px-2"
              onClick={() => handleSelect(null)}
            >
              <CaretLeft size={16} />
              {t("Conversas")}
            </Button>
            <div className="flex-1" />
            {/* A camada da conversa cobre o botão flutuante do Assistente: a
                entrada dele no celular é esta vaga (#6111). Vazia sem Assistente. */}
            <VagaDoAssistente />
            {selectedConversation && (
              <Button
                variant="ghost"
                size="sm"
                className="gap-1 px-2 xl:hidden"
                data-testid="ficha-no-celular"
                title={t("Ficha do contato")}
                aria-haspopup="dialog"
                aria-expanded={fichaAberta}
                onClick={(e) => abrirFicha(e.currentTarget)}
              >
                <IdentificationCard size={16} aria-hidden />
                {t("Ficha")}
              </Button>
            )}
          </div>
        )}
        {/* ─── A GAVETA DA FICHA É UMA SÓ (#4822) ───────────────────────────────
            Antes ela morava DENTRO da barra `md:hidden`: a gaveta existia, mas a
            única porta ficava abaixo de 768px, e entre 768 e 1279px não havia
            como abrir a ficha — nem o follow-up, que só é montado no painel
            (`CRMSidePanel`). Aqui o `Sheet` sobe para fora da barra e passa a
            ser UM só, controlado por `fichaAberta`; as duas portas (a barra do
            celular e o botão da faixa do meio no cabeçalho) só chamam
            `abrirFicha`, que guarda a porta para o foco voltar a ela. Continua sendo a MESMA gaveta e o MESMO
            `CRMSidePanel`: nenhum segundo painel é montado.

            Sem `SheetTrigger` porque são dois gatilhos em lugares diferentes da
            árvore — um `Root` do Radix aceita vários, mas dois botões com o
            mesmo papel acessível confundiriam `getByRole`. O conteúdo é portal,
            então onde o `Root` mora não muda o que aparece. */}
        {selectedConversation && (
          <Sheet open={fichaAberta} onOpenChange={setFichaAberta}>
            <SheetContent
              side="right"
              className="w-[min(22rem,90vw)] overflow-x-hidden overflow-y-auto overscroll-x-none p-0 [touch-action:pan-y_pinch-zoom]"
              onCloseAutoFocus={(e) => {
                e.preventDefault();
                portaDaFicha.current?.focus();
              }}
            >
              <SheetTitle className="sr-only">{t("Ficha do contato")}</SheetTitle>
              <CRMSidePanel conversation={selectedConversation} modulosIniciais={modulosDaLateral} />
            </SheetContent>
          </Sheet>
        )}
        {selectedConversation ? (
          <>
            {/* `key`: trocar de conversa desmonta a confirmação de Fechar/Arquivar
                aberta — senão o clique de dentro agiria sobre a conversa nova.
                `onAbrirFicha` é a PORTA DA FICHA ENTRE 768 E 1279px (#4822): o
                estado e a gaveta são daqui, o cabeçalho só desenha o botão na
                faixa que hoje não tem nem coluna nem barra de celular. */}
            <ConversationHeader
              key={selectedConversation.id}
              conversation={selectedConversation}
              agora={agoraJanela}
              onAbrirConversa={handleSelect}
              onBuscar={() =>
                buscaAberta
                  ? fecharBusca()
                  : setBusca({ conversaId: selectedConversation.id, termo: "" })
              }
              buscaAberta={buscaAberta}
              botaoBuscaRef={botaoBuscaRef}
              onAbrirFicha={abrirFicha}
              fichaAberta={fichaAberta}
            />
            {buscaAberta && (
              <div className="flex items-center gap-2 border-b border-border px-4 py-1.5">
                <MagnifyingGlass size={16} className="shrink-0 text-muted-foreground" aria-hidden />
                <input
                  type="search"
                  autoFocus
                  className="min-w-0 flex-1 bg-transparent py-1 text-base outline-hidden placeholder:text-muted-foreground md:text-sm"
                  aria-label={t("Buscar nas mensagens carregadas")}
                  placeholder={t("Buscar nas mensagens carregadas")}
                  value={busca.termo}
                  onChange={(e) => setBusca({ conversaId: busca.conversaId, termo: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") fecharBusca();
                  }}
                />
                <Button
                  variant="ghost"
                  size="sm"
                  className="w-11 shrink-0 px-0 lg:w-8"
                  aria-label={t("Fechar busca")}
                  onClick={fecharBusca}
                >
                  <X size={16} aria-hidden />
                </Button>
              </div>
            )}
            <div className="min-h-0 flex-1 overflow-hidden">
              <ChatThread
                conversationId={selectedConversation.id}
                agora={agoraJanela}
                ancoraDaRecuperacao={recuperacao.ancora}
                onRestaurarAncora={recuperacao.soltarAncora}
                onFalhaDaLeitura={registrarFalha}
                searchTerm={buscaAberta ? busca.termo : ""}
                provider={selectedConversation.channel_sessions?.provider ?? null}
                onResponder={setRespondendo}
                onEncaminhar={setEncaminhando}
                // O cartão da passagem escolhe o gesto a partir de quem é o dono
                // da conversa: sem dono convida a assumir, com outro dono diz
                // quem atende. Sem estes dois campos ele cairia no estado mais
                // conservador e ficaria mudo justamente para quem mais precisa.
                dono={{
                  userId: selectedConversation.assigned_to_user_id ?? null,
                  nome: selectedConversation.assigned_to_user_name ?? null,
                }}
                contatoId={selectedConversation.contacts?.id ?? null}
                contatoRecusaEnvio={Boolean(selectedConversation.contacts?.is_blocked || selectedConversation.contacts?.is_personal)}
              />
            </div>
            <RetentionNotice conversationId={selectedConversation.id} />
            {/* #5893: o volume de conversas NOVAS da conexão. Fica colada no
                composer de propósito — é ali que a próxima conversa nova vai
                nascer, e é ali que a decisão de abrir mais uma acontece. */}
            <AvisoDeRitmo conversationId={selectedConversation.id} />
            {selectedConversation.contacts?.id && (
              <NumeroForaDoAr
                key={`numero:${selectedConversation.id}`}
                conversationId={selectedConversation.id}
                channelSessionId={selectedConversation.channel_session_id}
                contactId={selectedConversation.contacts.id}
                contactPhone={selectedConversation.contacts.phone_number ?? null}
                onAbrirConversa={handleSelect}
              />
            )}
            {motivoDaJanela && (
              <JanelaFechadaAviso
                conversationId={selectedConversation.id}
                provider={selectedConversation.channel_sessions?.provider ?? null}
                motivo={motivoDaJanela}
              />
            )}
          </>
        ) : recuperando || estado === "sessao-expirada" ? (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-6 text-center text-sm text-muted-foreground" role="status">
            {estado === "sessao-expirada" ? (
              <>
                <p>{t("Sua sessão expirou. Entre de novo.")}</p>
                <Button asChild variant="outline" size="sm">
                  <Link href={`/login?next=${encodeURIComponent(`${pathname}?${searchParams}`)}`}>{t("Entrar")}</Link>
                </Button>
              </>
            ) : estado === "falhou" ? (
              <>
                <p>{t("Não foi possível recuperar a conversa agora.")}</p>
                <Button variant="outline" size="sm" onClick={recuperacao.tentarDeNovo}>{t("Tentar novamente")}</Button>
              </>
            ) : (
              <p>{t("Verificando o acesso à conversa…")}</p>
            )}
          </div>
        ) : selectionNotFound ? (
          <div className="flex h-full items-center justify-center px-6 text-center text-sm text-muted-foreground">
            {trocandoDeOrganizacao
              ? t("Verificando o acesso à conversa…")
              : t("Conversa não encontrada ou fora do seu acesso.")}
          </div>
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
            <ChatCircle size={36} weight="thin" className="text-text-subtle" aria-hidden />
            <p className="text-sm font-medium text-text-muted">{t("Selecione uma conversa")}</p>
            <p className="text-xs text-text-muted">{t("Ou navegue com J e K")}</p>
          </div>
        )}
        {conversaDoComposer && (
            <Composer
              key={rascunhoVivo ? `rascunho:${rascunhoVivo.conversationId}` : `composer:${editor.versao}`}
              ref={composerRef}
              conversationId={conversaDoComposer}
              // #5879: o `@` da resposta menciona participantes só em grupo de
              // canal que sabe mencionar — pergunta à capacidade, nunca ao nome.
              mencaoNoGrupo={travas.mencaoNoGrupo}
              suspenso={recuperando}
              rascunhoGuardado={editor.id === conversaDoComposer ? editor.rascunho : null}
              agendamentoLigado={travas.agendamentoLigado}
              blockedReason={travas.blockedReason}
              janelaFechada={motivoDaJanela}
              disabled={travas.disabled}
              // A CAIXA TRAVADA ATÉ ASSUMIR (#3012) — a opção é da ORGANIZAÇÃO e
              // chega pela mesma preferência que o menu (`interface_settings` em
              // `useAuth`). Desligada (o padrão) ninguém vê diferença: com ela
              // fora, a expressão é `false` em todo estado. Assumir a conversa
              // muda `assigned_to_user_id` e o compositor libera sozinho, porque
              // a decisão é recalculada a cada render sobre a conversa atual.
              aguardandoAssumir={travas.aguardandoAssumir}
              contactName={selectedConversation?.contacts?.name ?? null}
              contactDisplayName={selectedConversation?.contacts?.display_name}
              respondendo={respondendo}
              onCancelarResposta={() => setRespondendo(null)}
              currentContactId={selectedConversation?.contact_id}
              // A barra de recursos lembra o recolhimento POR usuário (#3282);
              // o id vem do `AuthProvider` daqui, não de dentro do compositor.
              usuarioId={user.id}
              // #3732: a recusa do envio pode dizer que a conversa continua em
              // outra conversa do MESMO contato, no número de quem responde —
              // e o botão da faixa abre essa conversa. É a mesma seleção que a
              // faixa do número fora do ar e o cabeçalho já usam.
              onAbrirConversa={handleSelect}
              // O microfone some no canal que recusa a nota de voz que ele grava
              // (Instagram/Facebook): a pergunta é à capability, nunca ao provider.
              recusaNotaDeVoz={travas.recusaNotaDeVoz}
              assinaHumanos={assinaHumanos}
              // O aviso é DA conversa da URL: trocar de conversa dentro da inbox
              // não pode deixar um texto sugerido no campo de outra pessoa.
              rascunho={rascunhoVivo}
              initialDraft={
                rascunhoVivo?.leitura.estado === "sugerido" ? rascunhoVivo.leitura.texto : ""
              }
            />
        )}
      </ColunaDaInbox>

      <ColunaDaInbox
        coluna="ficha"
        data-testid="ficha-em-coluna"
        className="hidden min-w-0 xl:block"
      >
        {!recuperando && <CRMSidePanel
          conversation={selectedConversation}
          recolhido={painelRecolhido}
          onAlternarRecolhido={alternarPainelDoContato}
          modulosIniciais={modulosDaLateral}
        />}
      </ColunaDaInbox>

      {/*
        AS DUAS DIVISÓRIAS (#2579) — só a partir do `md`, quando as colunas
        convivem; abaixo disso `efetivas` é `null` e nenhuma nasce.

        `absolute` de propósito: a alça não é um item da grade (não ocupa
        trilha), ela se apoia em cima da borda entre as duas — por isso a
        grade precisa do `relative`. A da lista anda pela ESQUERDA (o valor é
        a largura da lista); a da ficha pela DIREITA (o valor é a largura da
        ficha), o que evita medir a conversa para saber onde a terceira trilha
        começa.
      */}
      {efetivas && (
        <>
          <span
            role="separator"
            aria-orientation="vertical"
            aria-label={t("Ajustar largura da lista de conversas")}
            title={t("Arraste para ajustar a largura")}
            aria-valuenow={efetivas.lista}
            aria-valuemin={LIMITES_LISTA.min}
            aria-valuemax={LIMITES_LISTA.max}
            data-divisoria="lista"
            tabIndex={0}
            onPointerDown={(evento) => arrastar("lista", evento)}
            onDoubleClick={restaurarPadrao}
            onKeyDown={(evento) => teclarNaDivisoria("lista", evento)}
            className="group absolute inset-y-0 z-10 flex w-2 -translate-x-1/2 cursor-col-resize touch-none select-none items-stretch justify-center focus-visible:outline-hidden"
            style={{ left: `${efetivas.lista}px` }}
          >
            <span
              aria-hidden
              className="w-px bg-border transition-colors group-hover:bg-primary group-focus-visible:bg-primary"
            />
          </span>
          {faixa?.temFicha && !painelRecolhido && (
            <span
              role="separator"
              aria-orientation="vertical"
              aria-label={t("Ajustar largura da ficha do contato")}
              title={t("Arraste para ajustar a largura")}
              aria-valuenow={efetivas.ficha}
              aria-valuemin={LIMITES_FICHA.min}
              aria-valuemax={LIMITES_FICHA.max}
              data-divisoria="ficha"
              tabIndex={0}
              onPointerDown={(evento) => arrastar("ficha", evento)}
              onDoubleClick={restaurarPadrao}
              onKeyDown={(evento) => teclarNaDivisoria("ficha", evento)}
              className="group absolute inset-y-0 z-10 flex w-2 translate-x-1/2 cursor-col-resize touch-none select-none items-stretch justify-center focus-visible:outline-hidden"
              style={{ right: `${efetivas.ficha}px` }}
            >
              <span
                aria-hidden
                className="w-px bg-border transition-colors group-hover:bg-primary group-focus-visible:bg-primary"
              />
            </span>
          )}
        </>
      )}

      {!recuperando && estado !== "sessao-expirada" && <InboxKeyboardShortcuts
        visibleIds={visibleIds}
        selectedId={selectedId}
        onSelect={handleSelect}
        onFocusReply={handleFocusReply}
        onClaim={supportReadonly ? () => {} : handleClaim}
        onClose={supportReadonly ? () => {} : handleClose}
        onToggleHelp={() => setHelpOpen((v) => !v)}
      />}
      <ShortcutsHelpDialog open={helpOpen} onOpenChange={setHelpOpen} />
      <EncaminharDialog
        open={!!selectedConversation && encaminhando !== null}
        onOpenChange={(aberto) => {
          if (!aberto) {
            setEncaminhando(null);
            // Diálogo fechado, intenção zerada: reabrir depois — outra mensagem
            // ou até a mesma — tem de poder encaminhar de novo, com chave nova.
            encaminhar.limparIntencao();
          }
        }}
        conversas={conversasDaLista}
        conversationIdAtual={selectedConversation?.id ?? null}
        enviando={encaminhar.isPending}
        onEscolher={(destino) => {
          if (!encaminhando || !selectedConversation || !podeAgir(destino)) return;
          encaminhar.mutate(
            { id: encaminhando.id, conversationIdDestino: destino },
            { onSuccess: () => setEncaminhando(null) },
          );
        }}
      />
    </div>
    </CoresDosCanaisProvider>
    </OpenConversationProvider>
  );
}
