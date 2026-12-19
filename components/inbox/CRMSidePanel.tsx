"use client";

import { BotaoMarcarSemInteresse } from "@/components/contacts/BotaoMarcarSemInteresse";
import { CartaoDaCarteira } from "@/components/contacts/CartaoDaCarteira";
import { RoteirosDoContato } from "@/components/contacts/RoteirosDoContato";
import { AcervoSearch } from "./AcervoSearch";
import { LeadEnrichment } from "./LeadEnrichment";
import { AnuncioDoContato, type AnuncioDeOrigem, type AnuncioMaisRecente } from "./AnuncioDoContato";
import { UltimasComprasDoContato } from "@/components/contacts/UltimasCompras";
import { HospedagemDoContato } from "./HospedagemDoContato";
import type { ProspectEnrichment } from "@/lib/prospecting/schema";
import type { PersonalizacaoProspeccao } from "@/lib/prospecting/personalizar";
import type { SituacaoDaRecusaDeOfertas } from "@/lib/lgpd/sem-interesse";
import { useAuth } from "@/hooks/auth/AuthProvider";
import { roleAtLeast } from "@/lib/auth/types";
import { useLocaleDeData } from "@/hooks/i18n/useLocaleDeData";

import type { Locale } from "date-fns";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { useT } from "@/hooks/i18n/useT";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { format } from "date-fns";
import { ChipDeEtiqueta } from "@/components/tags/ChipDeEtiqueta";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Separator } from "@/components/ui/separator";
import { Input } from "@/components/ui/input";
import { Tag, Receipt, Users, ArrowRight, CaretDoubleLeft, CaretDoubleRight, CalendarCheck } from "@/lib/ui/icons";
import { apiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/types";
import { toast } from "sonner";
import type { ConversationWithContact } from "@/hooks/inbox/useConversationsRealtime";
import { activityLabel, actorLabel, actorShape } from "@/lib/leads/activity-vocabulary";
import { autorDaIntegracao, type IntegracaoDaAtividade } from "@/lib/leads/integracao-da-atividade";
import { soChavesAlteradas } from "@/lib/leads/custom-fields-so-diff";
import { rotuloDaRecorrencia } from "@/lib/leads/valor-recorrente";
import { lerCampoDeMoeda, valorDoCampoDeMoeda } from "@/lib/leads/campo-de-moeda";
import { MOEDA_PADRAO, formatValorDoNegocio, simboloDaMoeda } from "@/lib/money";
import { ConversationTagsEditor } from "./ConversationTagsEditor";
import { ContactTagsEditor } from "./ContactTagsEditor";
import { ChecklistDoCard } from "./ChecklistDoCard";
import { TarefasDaDemanda } from "./TarefasDaDemanda";
import { NovaTarefaDaConversa } from "./NovaTarefaDaConversa";
import { FollowupDoContato } from "./FollowupDoContato";
import { DialogoDosModulos } from "./DialogoDosModulos";
import { PainelDoContatoDesplegables } from "./painel-do-contato-desplegables";
import { useVista } from "./vista-context";
import {
  modulosPadrao,
  type IdModuloDaLateral,
  type ModuloDaLateral,
} from "@/lib/inbox/modulos-da-lateral";
import { useDefaultPipeline } from "@/hooks/pipelines/useDefaultPipeline";
import { LoseLeadDialog } from "@/components/kanban/LoseLeadDialog";
import { WinLeadDialog } from "@/components/kanban/WinLeadDialog";
import { diasNaEtapa } from "@/lib/kanban/barra-de-etapas";
import { NewLeadDialog } from "@/components/kanban/NewLeadDialog";
import { MoveToOtherPipelineDialog } from "@/components/kanban/MoveToOtherPipelineDialog";
import { CustomFieldsEditor, type CustomFieldDef } from "@/components/contacts/CustomFieldsEditor";
import { useEditLead } from "@/hooks/kanban/useUpdateLead";
import { useBulkAction } from "@/hooks/kanban/useBulkAction";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { PROXIMO_PASSO_DA_MENSAGEM_NOVA } from "@/lib/atendimento/proximo-passo-padrao";
import { rotuloParaAEquipe } from "@/lib/contacts/rotulo-do-contato";
import { phoneForDisplay } from "@/lib/channels/phone-variants";
import { AtalhosDoNegocio } from "@/components/kanban/AtalhosDoCard";
import type { AtalhoDoCard } from "@/lib/leads/atalhos-do-card";
import { AnotacoesDoCliente } from "@/components/inbox/AnotacoesDoCliente";
import { VendasDoNegocio } from "@/components/vendas/VendasDoNegocio";
import { useVendasDoNegocio } from "@/hooks/vendas/useVendasRegistradas";

interface Props {
  conversation: ConversationWithContact | null;
  /**
   * O painel inteiro recolhido (issue #3004): em vez do conteúdo, desenha só o
   * trilho com o botão de expandir — e a tela (`InboxLayout`) devolve a largura
   * ao fio da conversa. São DOIS valores, um estado: `recolhido` diz como
   * desenhar, `onAlternarRecolhido` diz se há controle.
   */
  recolhido?: boolean;
  /**
   * O clique do controle. Só existe na coluna do desktop: o painel do celular
   * abre dentro de um `Sheet`, que já tem o próprio gesto de fechar — por isso o
   * controle é OPCIONAL, como o `showCollapseControl` do menu da esquerda, e o
   * `Sheet` do Inbox não o passa.
   */
  onAlternarRecolhido?: () => void;
  /**
   * Os módulos que ESTA pessoa escolheu mostrar, na ordem dela (#3008), já
   * lidos no servidor (`app/app/inbox/page.tsx`) para o primeiro paint sair
   * certo. Ausente = o padrão do produto, que é a lateral de hoje: quem nunca
   * abriu o diálogo não pode ver a tela mudar por causa desta feature.
   */
  modulosIniciais?: ModuloDaLateral[];
}

interface LeadRow {
  id: string;
  title: string;
  status: string;
  value_cents: number | null;
  /** Com venda registrada o valor é a soma das vendas (migration 9450) — ver `ValorDoNegocio`. */
  valor_pelas_vendas?: boolean;
  /** Mensalidade do negócio (fatia 1 da #3602); `null`/ausente = sem recorrência. */
  recurring_value_cents?: number | null;
  recurring_period?: string | null;
  recurring_months?: number | null;
  currency: string | null;
  updated_at: string;
  /** Entrada na etapa atual e nascimento do negócio: os dias da barra de etapas (`diasNaEtapa`). */
  stage_changed_at?: string | null;
  created_at?: string | null;
  pipeline_id: string;
  custom_fields: Record<string, unknown> | null;
  field_defs: CustomFieldDef[];
  funil_nome: string | null;
  etapa_nome: string | null;
  /** Etiquetas do NEGÓCIO (`crm_leads.tags`) — só leitura aqui; ver `EtiquetasDoNegocio`. */
  tags?: string[] | null;
  stage_id?: string;
  /** As etapas ativas do funil, na ordem do quadro (rota crm-summary). */
  etapas_do_funil?: Array<{ id: string; name: string; is_won: boolean; is_lost: boolean }>;
  motivos_de_perda?: string[];
  /** `settings.won_reasons` do funil, já pela mesma régua do quadro (#5181). */
  won_reasons?: string[];
  /** `settings.won_reason_required`: só com ele o Inbox pergunta antes de fechar. */
  won_reason_required?: boolean;
  /**
   * Os atalhos do card do funil deste negócio (#3487) — o MODELO de link, como
   * está em `crm_pipelines.settings.atalhos`. O painel do Inbox não tem o quadro
   * em cache, então a rota `crm-summary` manda junto.
   */
  atalhos?: AtalhoDoCard[];
}

interface OrderRow {
  id: string;
  external_id: string | null;
  status: string | null;
  total_cents: number | null;
  currency: string | null;
  created_at: string;
}

interface ActivityRow {
  id: string;
  type: string;
  source_module: string;
  performed_at: string;
  payload: Record<string, unknown> | null;
  /** 0071 — o porquê legível e quem agiu. */
  reason: string | null;
  actor_kind: string | null;
  /**
   * O NOME de quem agiu. `actor_kind` responde "uma pessoa ou o agente?"; esta
   * responde "qual pessoa?" — e é a diferença entre "Transferiu a conversa ·
   * Você/time" e "Transferiu a conversa · Maria Silva", que é a pergunta que o
   * painel existe para responder. `null` é estado declarado (sem service role),
   * e aí a linha volta ao rótulo genérico.
   */
  performed_by_name?: string | null;
  /**
   * Quando um TOKEN de API agiu (#5160): o nome da integração, ou `nome: null`
   * se não deu para ler. `null`/ausente = não foi token, segue o rótulo do ator.
   */
  integracao?: IntegracaoDaAtividade;
}

/**
 * Passo 4 do cap. 5 — a demanda no lugar onde o humano atende.
 *
 * As outras três listas contam o que já aconteceu (negócio, pedido, histórico).
 * Esta conta o que **ainda não acabou**, que é a pergunta que a pessoa do outro
 * lado está fazendo. Sem ela, o atendente encerra a conversa sem saber que a
 * demanda continua aberta e sem próximo passo — e o vazamento só reaparece
 * depois, como número numa métrica que ele não abre.
 */
interface DemandaRow {
  id: string;
  revision: number;
  aberta_em: string;
  origem: string;
  estado: string;
  proximo_passo: string | null;
  proximo_passo_em: string | null;
  prazo_em: string | null;
}

interface DesfechoDraft {
  conversationId: string;
  contactId: string;
  demandaId: string;
  revision: number;
  desfecho: string;
  salvando: boolean;
}

function EncerrarDemanda({ draft, onAbrir, onAlterar, onFechar, onPronto }: {
  draft: DesfechoDraft | null;
  onAbrir: () => void;
  onAlterar: (patch: Partial<Pick<DesfechoDraft, "desfecho" | "salvando">>) => void;
  onFechar: () => void;
  onPronto: () => void;
}) {
  const t = useT();
  if (!draft) return <Button size="sm" variant="ghost" onClick={onAbrir}>{t("Encerrar demanda")}</Button>;
  return <form className="mt-2 space-y-2" onSubmit={async (event) => {
    event.preventDefault(); onAlterar({ salvando: true });
    try {
      await apiClient.patch(`/api/v1/demandas/${draft.demandaId}`, { action: "encerrar", desfecho: draft.desfecho, expected_revision: draft.revision });
      toast.success(t("Desfecho registrado.")); onFechar(); onPronto();
    } catch { toast.error(t("Não foi possível encerrar. Cancele esta edição e abra novamente para revisar o desfecho.")); onPronto(); }
    finally { onAlterar({ salvando: false }); }
  }}>
    <label className="block">{t("Desfecho")}
      <select aria-label={t("Desfecho da demanda")} className="mt-1 w-full rounded-md border bg-background p-2" value={draft.desfecho} onChange={(e) => onAlterar({ desfecho: e.target.value })}>
        <option value="resolvida">{t("Resolvida")}</option><option value="convertida">{t("Convertida")}</option>
        <option value="nao_procede">{t("Não procede")}</option><option value="encerrada_pelo_cliente">{t("Encerrada pelo cliente")}</option>
        <option value="perdida">{t("Perdida")}</option><option value="expirada_sem_resposta">{t("Expirada sem resposta")}</option>
      </select>
    </label>
    <p>{t("Registra o resultado desta demanda. As conversas dos outros canais permanecem disponíveis.")}</p>
    <Button size="sm" disabled={draft.salvando} type="submit">{t("Confirmar desfecho")}</Button>
    <Button size="sm" variant="ghost" type="button" disabled={draft.salvando} onClick={onFechar}>{t("Cancelar")}</Button>
  </form>;
}

const DESFECHO_LEGIVEL: Record<string, string> = {
  resolvida: "Resolvida", convertida: "Convertida", nao_procede: "Não procede",
  encerrada_pelo_cliente: "Encerrada pelo cliente", perdida: "Perdida", expirada_sem_resposta: "Expirada sem resposta",
};

/** Vocabulário de quem atende, não o do banco. */
const ESTADO_LEGIVEL: Record<string, string> = {
  aberta: "Aberta",
  em_atendimento: "Em atendimento",
  aguardando_cliente: "Aguardando o cliente",
};

function horasDesde(iso: string): number {
  return Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 3_600_000));
}

/**
 * Marcar o próximo passo, no lugar onde o atendente já está.
 *
 * Fica FECHADO por padrão: a lista costuma ter mais de uma demanda, e um campo
 * de texto aberto em cada uma transformaria a seção de contexto em formulário.
 * O botão é a promessa; o campo aparece quando alguém aceita.
 *
 * Sem data de propósito nesta superfície. Obrigar hora aqui faria o atendente
 * inventar uma para se livrar do campo — e data inventada é pior que ausente,
 * porque o Radar passa a cobrar no dia errado. A rota aceita
 * `proximo_passo_em`; quem precisa de compromisso datado usa o retorno.
 */
function MarcarProximoPasso({ demandaId, onPronto }: { demandaId: string; onPronto: () => void }) {
  const t = useT();
  const [aberto, setAberto] = useState(false);
  const [texto, setTexto] = useState("");
  const [salvando, setSalvando] = useState(false);

  async function salvar() {
    const passo = texto.trim();
    if (passo.length < 3) return;
    setSalvando(true);
    try {
      await apiClient.patch(`/api/v1/demandas/${demandaId}`, { proximo_passo: passo });
      setAberto(false);
      setTexto("");
      onPronto();
    } catch {
      // Falha NÃO fecha o campo: fechar devolveria a tela ao estado de sucesso
      // e o texto se perderia sem que ninguém tivesse gravado nada.
      toast.error(t("Não consegui salvar o próximo passo. Tente de novo."));
    } finally {
      setSalvando(false);
    }
  }

  if (!aberto) {
    return (
      <Button
        size="sm"
        variant="outline"
        className="mt-1.5 h-11 text-xs lg:h-7"
        data-testid="marcar-proximo-passo"
        onClick={() => setAberto(true)}
      >
        {t("Marcar próximo passo")}
      </Button>
    );
  }

  return (
    <div className="mt-1.5 space-y-1.5">
      <input
        autoFocus
        value={texto}
        onChange={(e) => setTexto(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") void salvar();
          if (e.key === "Escape") setAberto(false);
        }}
        maxLength={500}
        placeholder={t("O que acontece a seguir?")}
        aria-label={t("Próximo passo desta demanda")}
        data-testid="campo-proximo-passo"
        className="w-full rounded-md border border-input bg-background px-2 py-1 text-base focus:outline-hidden focus:ring-1 focus:ring-ring md:text-xs"
      />
      <div className="flex gap-1.5">
        <Button
          size="sm"
          className="h-11 text-xs lg:h-7"
          disabled={salvando || texto.trim().length < 3}
          data-testid="salvar-proximo-passo"
          onClick={() => void salvar()}
        >
          {salvando ? t("Salvando…") : t("Salvar")}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="h-11 text-xs lg:h-7"
          onClick={() => setAberto(false)}
        >
          {t("Cancelar")}
        </Button>
      </div>
    </div>
  );
}

function formatMoney(cents: number | null, currency: string | null): string {
  if (cents == null) return "—";
  const cur = currency ?? "BRL";
  try {
    return new Intl.NumberFormat("pt-BR", { style: "currency", currency: cur }).format(
      cents / 100,
    );
  } catch {
    return `${(cents / 100).toFixed(2)} ${cur}`;
  }
}

function shortDate(iso: string, locale: Locale): string {
  return format(new Date(iso), "dd/MM/yy HH:mm", { locale: locale });
}

/**
 * O que cada seção mostra quando não tem lista para mostrar.
 *
 * Peça única porque são TRÊS seções tomando a MESMA decisão — e foi por essa
 * decisão viver repetida em três lugares que as três mentiam juntas.
 *
 * Fora do componente de propósito: declarada dentro do corpo, ela vira um tipo
 * novo a cada render e o React remonta a peça inteira. O linter reprovou, com
 * razão — e eu tinha notado o cheiro e seguido em frente.
 *
 * Erro sem saída também é beco, por isso o botão.
 */
function SemLista({
  vazio,
  erro,
  onTentarDeNovo,
}: {
  vazio: string;
  erro: boolean;
  onTentarDeNovo: () => void;
}) {
  const t = useT();
  if (!erro) return <p className="mt-2 text-xs text-muted-foreground">{t(vazio)}</p>;
  return (
    <div className="mt-2 space-y-1">
      <p className="text-xs text-error-fg">{t("Não consegui ler estes dados.")}</p>
      <Button size="sm" variant="outline" onClick={onTentarDeNovo}>
        {t("Tentar de novo")}
      </Button>
    </div>
  );
}

/**
 * Só os campos do funil, no lugar onde a conversa acontece.
 *
 * Título e valor já têm casa no dossiê. Quem atende descobre o dado
 * customizado (CPF, plano, endereço) aqui — e tinha de ir no Kanban gravar.
 * As tags do negócio aparecem aqui só para LER (`EtiquetasDoNegocio`); editar
 * continua no dossiê.
 */
/**
 * O banco guarda `open`/`won`/`lost`; a tela mostrava a palavra crua (#943).
 *
 * ⚠️ NÃO troque "Ganho"/"Perdido" por `crm_pipelines.vocabulary` sem antes
 * mudar o que essa coluna guarda. O DEFAULT dela é o de e-commerce (`won:
 * Pago`, `lost: Cancelado`, supabase/baseline.sql) e nenhum caminho normal a
 * reescreve: o onboarding troca só as ETAPAS pelo quadro do ramo
 * (`fn_aplicar_quadro_do_onboarding` atualiza nome e slug do funil), e
 * `POST /api/v1/pipelines` não a preenche — quem escreve é só a tela Etapas do
 * funil, à mão. Lida daqui, ela faria uma clínica recém-instalada ver "Pago"
 * ao lado de "Consulta marcada". Guardado em
 * tests/unit/inbox-leads-recentes-com-funil.test.tsx.
 */
const STATUS_DO_LEAD: Record<string, string> = { open: "Aberto", won: "Ganho", lost: "Perdido" };

/**
 * O painel abriu antes de alguém ligar `won_reason_required` (#5181, revisão).
 *
 * O `crm-summary` em mãos ainda diz que o funil não pergunta, então o seletor
 * vai pelo `/bulk`; o servidor, que é quem manda, recusa com
 * `required_fields_missing` e põe `won_reason` em `details.faltando`. É este
 * sinal que faz o painel reler a regra e abrir a caixa do motivo.
 */
function faltouMotivoDoGanho(erro: unknown, leadId: string): boolean {
  if (!(erro instanceof ApiError) || erro.code !== "required_fields_missing") return false;
  // O `/bulk` devolve `details.faltando` indexado pelo id do negócio
  // (`faltandoPorCard`); uma lista solta também é aceita.
  const bruto = erro.details?.faltando;
  const faltando = Array.isArray(bruto)
    ? bruto
    : bruto && typeof bruto === "object"
      ? (bruto as Record<string, unknown>)[leadId]
      : undefined;
  return Array.isArray(faltando) && faltando.some((c) => (c as { chave?: unknown } | null)?.chave === "won_reason");
}

/**
 * As iniciais do avatar do topo fixo (#5472, item 7).
 *
 * O CRM não guarda foto de contato, então o "avatar" é o círculo com a inicial
 * do primeiro e do último nome — o mesmo desenho que os avatares de equipe já
 * usam. Nome com uma palavra só devolve uma letra; nome vazio, nenhuma (e o
 * círculo fica vazio, nunca com "undefined").
 */
function iniciaisDoNome(nome: string): string {
  const partes = nome.trim().split(/\s+/).filter(Boolean);
  if (partes.length === 0) return "";
  const primeira = partes[0]?.[0] ?? "";
  const ultima = partes.length > 1 ? (partes[partes.length - 1]?.[0] ?? "") : "";
  return `${primeira}${ultima}`.toUpperCase();
}

/** "Funil · Etapa" — sem isto dois leads de mesmo título ficam idênticos (#943). */
function ondeEstaOLead(l: LeadRow): string {
  return [l.funil_nome, l.etapa_nome].filter(Boolean).join(" · ");
}

/**
 * `line-clamp-2`, não `truncate` — e a diferença não depende de medir pixel.
 *
 * `truncate` corta numa linha só, e corte de texto some pela DIREITA: a metade
 * perdida é sempre a ETAPA, que é justamente a que diz onde o negócio está.
 * "Funil de Vendas Consultivas B2B · Proposta enviada" nesta coluna de 296px
 * viraria "Funil de Vendas Consul…" — o operador lê o funil, que ele já sabia,
 * e perde a etapa, que é o dado novo. A medida por ferramenta diria a partir de
 * QUE largura isso acontece; não muda QUAL metade morre, que é o defeito.
 *
 * Duas linhas dobram o orçamento sem mexer no texto (mesmo uso que
 * `Composer.tsx:259` e `MessageBubble.tsx:193` já fazem), e o `title` devolve a
 * frase inteira no hover para o resto — com o nome do funil cortado não há
 * outro lugar na tela onde lê-lo.
 *
 * ⚠️ NÃO medido: a largura em que a segunda linha também estoura, e o
 * comportamento em tela de celular (onde não há hover). Fica para quem rodar a
 * spec de tela com `getBoundingClientRect`.
 */
const CLASSES_DE_ONDE_ESTA = "line-clamp-2 text-muted-foreground";

/**
 * As tags do NEGÓCIO, só leitura, junto de funil e etapa.
 *
 * O painel mostrava as tags do contato e as da conversa, e as do negócio não
 * apareciam em lugar nenhum da conversa: quem atendia procurava a etiqueta que
 * uma automação ou um fluxo de acompanhamento lê (a condição de etiqueta lê
 * `crm_leads.tags`) e concluía que ela não existia. Sem editor aqui de
 * propósito: três editores de tag no mesmo painel confundem mais do que
 * ajudam, e o do negócio já existe no dossiê.
 */
function EtiquetasDoNegocio({ tags }: { tags: string[] | null | undefined }) {
  const t = useT();
  if (!tags || tags.length === 0) return null;
  return (
    <div data-testid="inbox-lead-tags" className="flex flex-wrap items-center gap-1 pt-0.5">
      <span className="text-xs text-muted-foreground">{t("Tags do negócio")}:</span>
      {tags.map((tag) => (
        <ChipDeEtiqueta key={tag} tag={tag} className="h-4 px-1.5 text-xs" />
      ))}
    </div>
  );
}

function InboxLeadEditor({
  leads,
  selecionadoId,
  onSelecionar,
  onSalvo,
  podeLevarParaOutroFunil,
  podeEditarValor,
  moedaDaOrg,
  onTrocouDeNegocio,
}: {
  leads: LeadRow[];
  selecionadoId: string | null;
  onSelecionar: (id: string) => void;
  onSalvo: () => void;
  /** Mesmo portão do Kanban (`pipeline.move_card`) — ver `LevarParaOutroFunil`. */
  podeLevarParaOutroFunil: boolean;
  /** O MESMO piso de editar o card (`agent`+) — ver `ValorDoNegocio`. */
  podeEditarValor: boolean;
  /** Moeda da organização, reserva de `lead.currency` no valor do negócio. */
  moedaDaOrg: string;
  /** Recarrega o resumo e deixa o negócio NOVO (se algum nasceu) virar o ativo. */
  onTrocouDeNegocio: () => void;
}) {
  const t = useT();
  const { vista: vistaDoPainel } = useVista();
  const ativo = leads.find((l) => l.id === selecionadoId) ?? leads[0]!;
  const status = (l: LeadRow) => t(STATUS_DO_LEAD[l.status] ?? l.status);
  /**
   * A MENSALIDADE do negócio, ao lado do valor único (fatia 1 da #3602).
   *
   * A régua é a mesma do card (`rotuloDaRecorrencia`), e `null` quando não há
   * recorrência: negócio de valor único continua mostrando um número só — a
   * mesma tela de antes. `sufixo` entra traduzido porque a frase é da tela, e a
   * regra de qual texto cabe em qual periodicidade é do módulo puro.
   */
  const recorrenteDoNegocio = (l: LeadRow) =>
    rotuloDaRecorrencia(l.recurring_value_cents, l.recurring_period, l.currency ?? "BRL", {
      sufixo: t("/mês"),
    });

  return (
    <div className="mt-2 space-y-2">
      {leads.length > 1 && (
        <ul className="space-y-1">
          {leads.map((l) => {
            const marcado = l.id === ativo.id;
            return (
              <li key={l.id}>
                <button
                  type="button"
                  data-testid={`inbox-lead-${l.id}`}
                  aria-pressed={marcado}
                  onClick={() => onSelecionar(l.id)}
                  className={cn(
                    "w-full rounded-md border p-2 text-left text-xs",
                    marcado ? "border-accent bg-accent/10" : "border-border",
                  )}
                >
                  <div className="truncate font-medium">{l.title}</div>
                  <div className={CLASSES_DE_ONDE_ESTA} title={ondeEstaOLead(l)}>
                    {ondeEstaOLead(l)}
                  </div>
                  <div className="text-muted-foreground">
                    {status(l)} · {formatMoney(l.value_cents, l.currency)}
                    {/* A MENSALIDADE ao lado do valor único (fatia 1 da #3602):
                        os dois aparecem, e o negócio de valor único fica sem
                        este trecho — nada de "/mês" inventado. */}
                    {recorrenteDoNegocio(l) && (
                      <span className="ml-1" data-testid={`inbox-lead-recorrente-${l.id}`}>
                        + {recorrenteDoNegocio(l)}
                      </span>
                    )}
                  </div>
                  <EtiquetasDoNegocio tags={l.tags} />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {leads.length === 1 && (
        <div data-testid="inbox-lead-unico" className="text-xs text-muted-foreground">
          <p>{ativo.title} · {status(ativo)}</p>
          {/* O valor do negócio — único e recorrente — também no caso de UM só
              negócio, que antes não mostrava valor nenhum no painel (fatia 1
              da #3602: quem atende precisa ver o contrato sem abrir o quadro). */}
          {/* Vista simples (fork): negócio sem valor não mostra a linha "—". */}
          {(ativo.value_cents != null || vistaDoPainel !== "simples") && (
            <p data-testid="inbox-lead-unico-valor">
              {formatMoney(ativo.value_cents, ativo.currency)}
              {recorrenteDoNegocio(ativo) && <> + {recorrenteDoNegocio(ativo)}</>}
            </p>
          )}
          <p className={CLASSES_DE_ONDE_ESTA} title={ondeEstaOLead(ativo)}>
            {ondeEstaOLead(ativo)}
          </p>
          <EtiquetasDoNegocio tags={ativo.tags} />
        </div>
      )}
      {/*
        A ETAPA DO NEGÓCIO SAI DAQUI (#5472, item 8): ela é o dado mais usado por
        quem vende e passou a viver no cartão em destaque da aba Resumo, que
        abre sem rolar. Continua o MESMO componente (`EtapaDoNegocio`), uma vez
        só na tela — duplicar o seletor daria dois combobox com o mesmo nome
        acessível e duas leituras do mesmo negócio.
      */}
      {/*
        ABRIR O NEGÓCIO NO QUADRO DO FUNIL (issue #3004).

        Antes, ir do atendimento ao card exigia sair do Inbox, abrir o quadro e
        procurar o negócio na mão — trabalho que o próprio sistema já sabia fazer:
        a rota do funil entende `?lead=`, o MESMO parâmetro que
        `app/app/leads/[id]/page.tsx` já usa para jogar quem chega pela captação
        direto no negócio (`KanbanBoard.leadInicial` abre o dossiê do card). Aqui
        só se reusa essa âncora com o `pipeline_id` do negócio ativo — nada novo
        de rota, nada de quadro reimplementado.
      */}
      <Button asChild size="sm" variant="outline" className="h-11 w-full text-xs lg:h-7">
        <Link
          href={`/app/pipelines/${ativo.pipeline_id}?lead=${ativo.id}`}
          data-testid="inbox-abrir-no-funil"
        >
          <ArrowRight size={12} className="mr-1" weight="regular" aria-hidden />
          {t("Abrir no funil")}
        </Link>
      </Button>
      <LevarParaOutroFunil
        key={`levar-${ativo.id}`}
        lead={ativo}
        podeLevar={podeLevarParaOutroFunil}
        onTrocouDeNegocio={onTrocouDeNegocio}
      />
      <CamposDoFunil
        key={ativo.id}
        leadId={ativo.id}
        pipelineId={ativo.pipeline_id}
        fieldDefs={ativo.field_defs ?? []}
        valores={ativo.custom_fields ?? {}}
        onSalvo={onSalvo}
      />
      {/* Tudo que é FUNIL fica acima (etapa, abrir, levar, campos); o VALOR do
          negócio fica aqui embaixo, separado por uma linha. Antes ele ficava
          no meio dos botões do funil. */}
      <div className="border-t border-border pt-3">
        <ValorDoNegocio
          key={`valor-${ativo.id}`}
          lead={ativo}
          moeda={ativo.currency ?? moedaDaOrg}
          podeEditar={podeEditarValor}
          onSalvo={onSalvo}
        />
      </div>
    </div>
  );
}

/**
 * O NEGÓCIO EM DESTAQUE, na primeira aba (#5472, item 8).
 *
 * É o dado mais usado por quem vende — empreendimento, onde está no funil, o
 * valor e a ETAPA, alterável aqui mesmo — e ele ficava no fim de uma coluna de
 * ~3.700 px, dentro de "Negócios recentes". A aba Resumo abre com ele, então o
 * cartão aparece sem rolar a 1440×900.
 *
 * Nada de seletor novo: quem move a etapa continua sendo o `EtapaDoNegocio` da
 * entrega anterior (mesma rota, `/api/v1/leads/bulk` ação `move`), agora montado
 * aqui — e só aqui, para não haver dois combobox com o mesmo nome acessível.
 */
function NegocioEmDestaque({
  lead,
  moeda,
  onMovido,
}: {
  lead: LeadRow;
  /** Moeda da organização, reserva de `lead.currency`. */
  moeda: string;
  onMovido: () => void;
}) {
  const t = useT();
  const { vista: vistaDoPainel } = useVista();
  return (
    <section
      data-testid="inbox-negocio-em-destaque"
      className="rounded-lg border border-accent/40 bg-accent/5 p-3"
    >
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-xs font-semibold text-text">{t("Negócio em destaque")}</h3>
        {(lead.value_cents != null || vistaDoPainel !== "simples") && (
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
            {formatMoney(lead.value_cents, lead.currency ?? moeda)}
          </span>
        )}
      </div>
      <p className="mt-1 truncate text-sm font-medium" title={lead.title}>
        {lead.title}
      </p>
      <p className={CLASSES_DE_ONDE_ESTA} title={ondeEstaOLead(lead)}>
        {ondeEstaOLead(lead)}
      </p>
      <div className="mt-2">
        <EtapaDoNegocio key={`destaque-etapa-${lead.id}`} lead={lead} onMovido={onMovido} />
      </div>
    </section>
  );
}

/**
 * O VALOR DO NEGÓCIO — editável, no bloco do card (issue #4546).
 *
 * O painel já mostrava o valor em "Negócios recentes", mas SEMPRE para leitura:
 * preencher ou corrigir exigia sair da conversa, abrir o card no funil e voltar.
 * Na prática a venda fechava na conversa e o valor ficava em branco — o que
 * mente na previsão do funil, nas metas por vendedor e no Faturamento, que leem
 * o `value_cents` OFICIAL do negócio. É este campo que o alimenta.
 *
 * Nada de gravação nova: o caminho é o do quadro — `useEditLead`
 * (`PATCH /api/v1/leads/[id]`), cuja rota já aceita `value_cents` e cujo handler
 * já registra a edição na timeline do negócio (`lead_edited`, «o valor»). E nada
 * de máscara nova: a leitura é `lerCampoDeMoeda` e o eco é `formatValorDoNegocio`
 * (`lib/leads/campo-de-moeda.ts` / `lib/money.ts`), os mesmos do dossiê.
 *
 * PERMISSÃO: o piso é o de EDITAR O CARD — `agent`+, a mesma régua que
 * `resolveAuthDual({ role: "agent" })` cobra no `PATCH` e que o quadro usa. Quem
 * está abaixo vê o valor e só. O portão chega como prop (e não por
 * `usePermission`) pelo mesmo motivo do `LevarParaOutroFunil`: os dublês de
 * `useAuth` dos testes do painel não expõem aquele hook.
 *
 * CAMPO VAZIO NÃO APAGA: apagar o valor existente em silêncio é o efeito que
 * ninguém pediu. Vazio (ou sem número) recusa o salvamento e avisa.
 */
function ValorDoNegocio({
  lead,
  moeda,
  podeEditar,
  onSalvo,
}: {
  lead: LeadRow;
  /** A moeda do NEGÓCIO; a da organização é a reserva (ver `InboxLeadEditor`). */
  moeda: string;
  /** `agent`+ — o MESMO piso de editar o card. */
  podeEditar: boolean;
  onSalvo: () => void;
}) {
  const t = useT();
  const edit = useEditLead(lead.pipeline_id);
  // Uma porta só para "quanto vendeu" (#5124): o bloco Vendas, com "Registrar
  // venda" em cima e as vendas embaixo. O campo ao lado é a ESTIMATIVA, e só
  // existe enquanto o negócio não tem venda (doc 413, resposta B): ela alimenta
  // a previsão do funil, as metas e o Faturamento. Com venda, o valor é a soma
  // (gatilho da 9450) e o campo some. O critério é o do `EditLeadDialog`: a
  // lista OU a coluna do negócio, para o campo não piscar enquanto a lista carrega.
  const { data: vendas } = useVendasDoNegocio(lead.id);
  const temVenda = (Array.isArray(vendas) && vendas.length > 0) || lead.valor_pelas_vendas === true;
  const textoDoBanco = lead.value_cents == null ? "" : valorDoCampoDeMoeda(lead.value_cents / 100, moeda);
  const [texto, setTexto] = useState(textoDoBanco);
  // O valor relido entra no campo quando a pessoa não o mexeu: apagar a última
  // venda devolve o valor digitado (decisão 2B do doc 396), e o campo volta com
  // ELE, não com a soma que estava em memória.
  const [textoCarregado, setTextoCarregado] = useState(textoDoBanco);
  if (textoCarregado !== textoDoBanco) {
    setTextoCarregado(textoDoBanco);
    if (texto === textoCarregado) setTexto(textoDoBanco);
  }
  const [erro, setErro] = useState<string | null>(null);
  // O eco do quadro: dinheiro nunca é interpretado em silêncio.
  const entendido = texto.trim() === "" ? null : lerCampoDeMoeda(texto, moeda);

  async function salvar() {
    if (texto.trim() === "") {
      setErro(t("Informe o valor."));
      return;
    }
    const cents = lerCampoDeMoeda(texto, moeda);
    if (cents === null) {
      setErro(t("Valor inválido"));
      return;
    }
    setErro(null);
    try {
      await edit.mutateAsync({ leadId: lead.id, patch: { value_cents: cents } });
      // O que acabou de gravar fica escrito na régua da moeda — «R$ 1.234,56».
      setTexto(valorDoCampoDeMoeda(cents / 100, moeda));
      toast.success(t("Valor atualizado."));
      onSalvo();
    } catch {
      // o hook já mostrou o erro
    }
  }

  const previsto = temVenda ? null : podeEditar ? (
    <div className="space-y-1">
      <label className="block text-xs font-medium text-text" htmlFor={`valor-${lead.id}`}>
        {t("Valor previsto")} ({simboloDaMoeda(moeda)})
      </label>
      <div className="flex items-center gap-1">
        <Input
          id={`valor-${lead.id}`}
          data-testid="inbox-valor-input"
          className="h-8 text-base md:text-xs"
          inputMode="decimal"
          placeholder="0,00"
          value={texto}
          aria-invalid={erro ? true : undefined}
          onChange={(e) => {
            setTexto(e.target.value);
            setErro(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void salvar();
            }
          }}
        />
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-8 shrink-0 text-xs"
          data-testid="inbox-valor-salvar"
          disabled={edit.isPending}
          onClick={() => void salvar()}
        >
          {t("Salvar")}
        </Button>
      </div>
      {entendido !== null && (
        <p className="text-xs text-muted-foreground">= {formatValorDoNegocio(entendido, moeda)}</p>
      )}
      {erro && <p className="text-xs text-error-fg">{erro}</p>}
    </div>
  ) : (
    <div className="space-y-0.5">
      <span className="block text-xs font-medium text-text">{t("Valor previsto")}</span>
      <p className="text-xs text-muted-foreground" data-testid="inbox-valor-somente-leitura">
        {formatMoney(lead.value_cents, lead.currency)}
      </p>
    </div>
  );

  return (
    <div className="space-y-3" data-testid="inbox-valor-do-negocio">
      {previsto}
      <div className="space-y-1" data-testid="inbox-vendas">
        <span className="block text-xs font-medium text-text">{t("Vendas")}</span>
        <VendasDoNegocio
          leadId={lead.id}
          titulo={lead.title}
          moeda={moeda.toUpperCase()}
          somenteLeitura={!podeEditar}
          aoMudar={onSalvo}
          compacto
        />
      </div>
    </div>
  );
}

/**
 * Mover o negócio de etapa SEM sair da conversa — ex.: passar a "Pedido
 * confirmado" quando o cliente confirma pelo WhatsApp. Antes só dava pelo quadro
 * do funil: quem atendia tinha de sair da conversa, achar o card e arrastá-lo.
 *
 * Usa o MESMO caminho do "Mover para…" do quadro (`/api/v1/leads/bulk`, que
 * posiciona o card no banco e emite atividade, evento e auditoria), então a
 * etapa que avisa na Central avisa igual. A etapa de PERDA aparece também, mas
 * não move direto: ela pede o motivo, então abre o mesmo `LoseLeadDialog` do
 * quadro (issue #2871). A de GANHO só pede motivo quando o funil liga
 * `settings.won_reason_required` (#5181, item 2): aí abre o mesmo
 * `WinLeadDialog` do card e move pelo `POST /leads/[id]/move`, a escrita do
 * quadro — o `/win` fecharia o negócio mas perderia `lead.stage_changed`.
 */
function EtapaDoNegocio({
  lead,
  onMovido,
}: {
  lead: LeadRow;
  onMovido: () => void;
}) {
  const t = useT();
  const mover = useBulkAction(lead.pipeline_id);
  const qc = useQueryClient();
  const [perdendo, setPerdendo] = useState(false);
  const [ganhando, setGanhando] = useState(false);
  /**
   * A etapa de ganho escolhida no seletor. O diálogo é UM só e não conhece o
   * `<Select>`: ele devolve o motivo, e quem escreve é esta função — pelo
   * `/move`, com o `stage_id` que a pessoa clicou.
   */
  const [etapaDeGanho, setEtapaDeGanho] = useState<string | null>(null);
  /**
   * A etapa que o LOTE recusou por falta de motivo (#5181, revisão). Ela abre
   * a caixa quando a releitura do resumo confirma que o funil passou a exigir
   * o motivo; antes disso a `exigido` do diálogo ainda seria a velha.
   */
  const [etapaDeGanhoPendente, setEtapaDeGanhoPendente] = useState<string | null>(null);
  const etapas = lead.etapas_do_funil ?? [];
  const exigeMotivoDoGanho = lead.won_reason_required === true;
  const dias = diasNaEtapa(lead);

  useEffect(() => {
    if (etapaDeGanhoPendente && lead.won_reason_required === true) {
      setEtapaDeGanho(etapaDeGanhoPendente);
      setGanhando(true);
      setEtapaDeGanhoPendente(null);
    }
  }, [etapaDeGanhoPendente, lead.won_reason_required]);

  if (!lead.stage_id || etapas.length === 0) return null;

  async function escolher(stageId: string) {
    if (stageId === lead.stage_id) return;
    const destino = etapas.find((e) => e.id === stageId);
    if (destino?.is_lost) {
      setPerdendo(true);
      return;
    }
    if (destino?.is_won && exigeMotivoDoGanho) {
      setEtapaDeGanhoPendente(null);
      setEtapaDeGanho(stageId);
      setGanhando(true);
      return;
    }
    try {
      await mover.mutateAsync({ action: "move", lead_ids: [lead.id], params: { stage_id: stageId } });
      toast.success(t("Etapa atualizada."));
      onMovido();
    } catch (erro) {
      if (faltouMotivoDoGanho(erro, lead.id)) {
        // A regra mudou no servidor desde a leitura do resumo: relê e abre a
        // caixa quando `won_reason_required` chegar como true.
        setEtapaDeGanhoPendente(stageId);
        onMovido();
        return;
      }
      // o hook já mostrou o erro
    }
  }

  /**
   * A escrita do ganho pelo Inbox, quando o funil exige o motivo.
   *
   * O `WinLeadDialog` NÃO fecha pelo `/win` aqui: `/win` emite `lead.won` mas
   * não `lead.stage_changed`, e a etapa que avisa na Central deixaria de
   * avisar. O `/move` já aceita `won_reason`, grava na MESMA escrita e emite o
   * evento de etapa — é o caminho do quadro. O `expected_updated_at` é o do
   * resumo que o painel mostra; se o negócio mudou no meio, o 409 aparece na
   * caixa e o painel relê.
   */
  async function ganharComMotivo(wonReason: string) {
    if (!etapaDeGanho) return;

    // A LEITURA MAIS NOVA MANDA. Depois de um 409 o painel relê o resumo, e o
    // `lead` desta renderização pode já estar fechado por outra pessoa ou
    // apontar para uma etapa que deixou de ser a de ganho. Escrever aqui
    // sobrescreveria o motivo de quem ganhou antes (e emitiria um
    // `stage_changed` de ida e volta para a mesma etapa), ou moveria o
    // negócio para uma etapa que já não fecha como ganho.
    const destino = etapas.find((e) => e.id === etapaDeGanho);
    // Só o GANHO de outra pessoa bloqueia: um negócio perdido pode virar
    // ganho de propósito (o cliente voltou, o resultado foi marcado errado).
    if (lead.status === "won" || lead.stage_id === etapaDeGanho) {
      toast.error(
        t("Este negócio já está encerrado. Confira o estado atual antes de tentar de novo."),
      );
      setGanhando(false);
      setEtapaDeGanho(null);
      return;
    }
    if (!destino?.is_won) {
      toast.error(t("A etapa de ganho deste funil mudou. Escolha a etapa de novo."));
      setGanhando(false);
      setEtapaDeGanho(null);
      return;
    }

    try {
      await apiClient.post(`/api/v1/leads/${lead.id}/move`, {
        stage_id: etapaDeGanho,
        expected_updated_at: lead.updated_at,
        won_reason: wonReason,
      });
      // O painel do Inbox relê sozinho, mas o quadro e a lista do funil moram
      // no cache `["board", pipelineId]`; sem esta invalidação, quem acabou de
      // ganhar pela conversa volta ao funil e ainda vê o card aberto.
      qc.invalidateQueries({ queryKey: ["board", lead.pipeline_id] });
    } catch (erro) {
      // Relê em TODO erro: a lista do funil pode ter mudado entre abrir e
      // confirmar (é o caso do won_reason_invalid), e a caixa precisa das
      // opções novas para a segunda tentativa. O erro sobe para o diálogo,
      // que mostra o texto do servidor ou o toast dos outros casos.
      onMovido();
      throw erro;
    }
  }

  return (
    <div className="space-y-1" data-testid="inbox-etapa-do-negocio">
      {/* Só o seletor de etapa: a barra rolável de etapas que
          ficava aqui em cima repetia a mesma escolha e poluía a coluna estreita
          do Inbox. No dossiê do quadro a barra continua. O que só a barra
          mostrava — os dias na etapa atual — fica aqui, ao lado do rótulo (é
          para isso que a rota `crm-summary` manda `stage_changed_at`). */}
      <div className="flex items-baseline justify-between gap-2">
        <label className="block text-xs font-medium text-text" htmlFor={`etapa-${lead.id}`}>
          {t("Etapa do funil")}
        </label>
        {dias !== null && (
          <span className="text-xs text-text-muted" title={t("Dias na etapa atual")} data-testid="inbox-dias-na-etapa">
            {dias === 1 ? t("1 dia") : t("{n} dias").replace("{n}", String(dias))}
          </span>
        )}
      </div>
      <Select value={lead.stage_id} onValueChange={(v) => void escolher(v)} disabled={mover.isPending}>
        <SelectTrigger id={`etapa-${lead.id}`} className="h-8 w-full text-xs" data-testid="inbox-etapa-select">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {etapas.map((e) => (
            <SelectItem key={e.id} value={e.id} className="text-xs">
              {e.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <LoseLeadDialog
        open={perdendo}
        onOpenChange={setPerdendo}
        leadId={lead.id}
        leadLabel={lead.title}
        pipelineId={lead.pipeline_id}
        onPerdido={onMovido}
        motivos={lead.motivos_de_perda}
      />
      {/*
        A JANELA DO GANHO É A MESMA DO CARD (#5181, item 2) — não uma segunda
        caixa. O funil só a vê quando `won_reason_required` está ligado; sem
        isso o caminho continua o movimento direto pelo lote, como antes. O
        `onConfirm` manda a escrita para o `/move` (e não para o `/win`), que
        preserva `lead.stage_changed`.
      */}
      <WinLeadDialog
        open={ganhando}
        onOpenChange={(aberto) => {
          setGanhando(aberto);
          if (!aberto) setEtapaDeGanho(null);
        }}
        leadId={lead.id}
        pipelineId={lead.pipeline_id}
        leadLabel={lead.title}
        motivos={lead.won_reasons ?? []}
        exigido={exigeMotivoDoGanho}
        onConfirm={ganharComMotivo}
        onGanho={onMovido}
      />
    </div>
  );
}

/**
 * "Levar para outro funil" no lead ATIVO da conversa — o que faltava ao lado de
 * "Etapa do funil". Antes, mudar de funil exigia sair, abrir o Kanban, achar o
 * card e usar a mesma ação lá.
 *
 * Nada de transferência é reimplementado aqui: abre o MESMO diálogo do quadro
 * (`components/kanban/MoveToOtherPipelineDialog`, o que `KanbanCardActions`
 * usa), que por sua vez reusa `useMoveLeadToPipeline` / `useDestinosDeFunil` e a
 * rota `POST /api/v1/leads/[id]/clone` — a rota cria o negócio no funil destino
 * (na etapa de entrada escolhida, ou na primeira aberta quando ninguém escolhe,
 * issue #3643) e encerra a origem com o motivo canônico.
 *
 * O portão é o do Kanban: `pipeline.move_card` (agent+) — a MESMA chave de
 * `usePermission` em `KanbanCardActions` e o mesmo piso que `POST /clone` exige
 * (`requireRole("agent")`). Aqui a régua entra escrita como `roleAtLeast` porque
 * este painel já resolve `podeCriarTarefa` assim (o `usePermission` não sobrevive
 * aos dublês de `useAuth` dos testes do painel); a semântica é idêntica — floor
 * `agent` mais o atalho do platform admin. Mostrar a ação a quem o servidor
 * recusaria seria prometer o que não se cumpre.
 *
 * O erro sai como toast pelo `onError` do hook (o próprio `showApiError` do
 * quadro, em `ApiErrorToast`), e o diálogo fica ABERTO para o operador ler e
 * corrigir — igual ao card.
 */
function LevarParaOutroFunil({
  lead,
  podeLevar,
  onTrocouDeNegocio,
}: {
  lead: LeadRow;
  podeLevar: boolean;
  onTrocouDeNegocio: () => void;
}) {
  const t = useT();
  const [aberto, setAberto] = useState(false);
  if (!podeLevar) return null;

  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="h-11 w-full text-xs lg:h-7"
        data-testid="inbox-levar-para-outro-funil"
        onClick={() => setAberto(true)}
      >
        {t("Levar para outro funil")}
      </Button>
      <MoveToOtherPipelineDialog
        open={aberto}
        onOpenChange={(next) => {
          setAberto(next);
          // Fechar — confirmar OU cancelar — relê o resumo: quem decide se a
          // seleção muda é o diff de ids em `load`, não este evento. Assim um
          // cancelamento não troca o negócio ativo por engano.
          if (!next) onTrocouDeNegocio();
        }}
        leadId={lead.id}
        pipelineId={lead.pipeline_id}
      />
    </>
  );
}

function CamposDoFunil({
  leadId,
  pipelineId,
  fieldDefs,
  valores,
  onSalvo,
}: {
  leadId: string;
  pipelineId: string;
  fieldDefs: CustomFieldDef[];
  valores: Record<string, unknown>;
  onSalvo: () => void;
}) {
  const t = useT();
  const edit = useEditLead(pipelineId);
  const [customFields, setCustomFields] = useState(valores);
  // A RÉGUA do diff (issue #2132): o valor carregado quando o painel abriu.
  // Só o que a pessoa mudar daqui vai viajar — o merge é do servidor.
  const [camposCarregados, setCamposCarregados] = useState(valores);

  if (fieldDefs.length === 0) {
    return <p className="text-xs text-muted-foreground">{t("Este funil não tem campos extras.")}</p>;
  }

  async function salvar() {
    const payload = soChavesAlteradas(camposCarregados, customFields);
    try {
      await edit.mutateAsync({ leadId, patch: { custom_fields: payload } });
      // O que acabou de gravar vira a nova régua: o próximo salvamento não
      // reenvia este, e uma limpeza alheia no intervalo não é atropelada.
      setCamposCarregados({ ...customFields });
      toast.success(t("Campos atualizados"));
      onSalvo();
    } catch {
      // toast already shown
    }
  }

  return (
    <div className="space-y-3">
      <CustomFieldsEditor
        fields={fieldDefs}
        value={customFields}
        onChange={setCustomFields}
        mode="lead"
        leadId={leadId}
        className="gap-3 md:grid-cols-1"
      />
      <Button
        size="sm"
        className="h-11 w-full text-xs lg:h-7"
        disabled={edit.isPending}
        onClick={() => void salvar()}
      >
        {edit.isPending ? "Salvando…" : "Salvar"}
      </Button>
    </div>
  );
}

/**
 * O CONTROLE DE RECOLHER O PAINEL INTEIRO (issue #3004).
 *
 * Mesmo ícone e mesmo vocabulário do recolher do menu da esquerda
 * (`BotaoDeRecolher` em `components/shell/Sidebar.tsx`): `CaretDoubleLeft` para
 * recolher, `CaretDoubleRight` para expandir, o verbo "Recolher"/"Expandir" no
 * rótulo. O que muda é o ALVO na frase: aqui há dois recolhedores na mesma tela,
 * e um leitor de tela que ouvisse "Recolher" nos dois não saberia qual. O
 * alvo explícito ("painel do contato") é o que os distingue — o vocabulário
 * continua o mesmo.
 *
 * É `Link`/botão próprio e não o `Button` do design system porque o recolher da
 * esquerda também não é: é um controle de casca, discreto (`text-muted-foreground`
 * até o hover), que não compete com as ações do contato.
 */
function BotaoDeRecolherDoPainel({
  recolhido,
  onAlternar,
}: {
  recolhido: boolean;
  onAlternar: () => void;
}) {
  const t = useT();
  // Um rótulo só para `aria-label` e `title`: os dois nomeiam a MESMA ação.
  const rotulo = recolhido ? t("Expandir painel do contato") : t("Recolher painel do contato");
  return (
    <button
      type="button"
      onClick={onAlternar}
      // Vocabulário e ícone iguais aos do menu da esquerda (`BotaoDeRecolher`).
      className={cn(
        "flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-accent/50 hover:text-foreground",
        recolhido && "justify-center",
      )}
      aria-label={rotulo}
      aria-expanded={!recolhido}
      title={rotulo}
      data-testid="inbox-recolher-painel"
    >
      {recolhido ? (
        <CaretDoubleRight size={14} aria-hidden />
      ) : (
        <CaretDoubleLeft size={14} aria-hidden />
      )}
      {!recolhido && <span>{t("Recolher")}</span>}
    </button>
  );
}

export function CRMSidePanel({
  conversation,
  recolhido = false,
  onAlternarRecolhido,
  modulosIniciais,
}: Props) {
  const { user, activeOrg } = useAuth();
  // As capacidades da organização decidem os blocos de módulo opcional
  // (`CAPACIDADE_DO_MODULO`): sem `hotelaria`, nem o bloco nem o diálogo o mostram.
  const capacidades = useMemo(() => activeOrg?.capacidades_ligadas ?? [], [activeOrg?.capacidades_ligadas]);
  const readonly = user.support?.access_mode === "support_readonly";
  // Criar tarefa é `agent`+ (a rota cobra `requireRole("agent")`): a MESMA régua
  // da tela de Tarefas (`app/app/tasks/page.tsx`). `readonly` sozinho deixava o
  // `viewer` ver "Nova tarefa", preencher e levar 403 ao salvar (#2842).
  const podeCriarTarefa = (user.is_platform_admin && !user.support) || roleAtLeast(activeOrg?.role, "agent");
  // A MESMA régua do Kanban para "Levar para outro funil": `pipeline.move_card`
  // (agent+) é a chave que `KanbanCardActions` consulta e o piso que
  // `POST /api/v1/leads/[id]/clone` cobra no servidor. Escrita como `roleAtLeast`
  // pelo mesmo motivo de `podeCriarTarefa` acima — os dublês de `useAuth` dos
  // testes deste painel não expõem `usePermission`, e a semântica é a mesma.
  const podeLevarParaOutroFunil = (user.is_platform_admin && !user.support) || roleAtLeast(activeOrg?.role, "agent");
  // EDITAR O VALOR DO NEGÓCIO é editar o CARD: `agent`+ é o piso que o
  // `PATCH /api/v1/leads/[id]` cobra (`resolveAuthDual({ role: "agent" })`) e a
  // régua do quadro. Abaixo disso o campo aparece só para leitura (#4546).
  const podeEditarValor = (user.is_platform_admin && !user.support) || roleAtLeast(activeOrg?.role, "agent");
  // O MESMO piso da ficha do contato para o bloco da carteira (#2591): `agent`+
  // é quem LÊ a carteira (o GET da rota cobra `requireRole("agent")`), e o
  // `viewer` receberia 403. Escrever é outra régua — e ela NÃO é decidida aqui:
  // quem responde "posso mudar a carteira DESTE cliente?" é o servidor, no
  // `pode_alterar` do GET, e o `CartaoDaCarteira` lê essa resposta (#3746).
  const podeVerCarteira = (user.is_platform_admin && !user.support) || roleAtLeast(activeOrg?.role, "agent");
  // A BIBLIOTECA do acervo é `manager`+ — a página `/app/ai/knowledge/sources`
  // redireciona o resto para /403 e o GET do conteúdo cobra o mesmo papel. A
  // CONSULTA ao lado é `agent`+ (a rota de busca). É por isso que a régua do
  // botão "abrir o material de origem" no trecho é ESTA, e não a da busca: o
  // painel mostra o nome da fonte a quem só pergunta, e o link a quem abre.
  const podeAbrirAcervo = (user.is_platform_admin && !user.support) || roleAtLeast(activeOrg?.role, "manager");
  // "MARCAR SEM INTERESSE" (decisão D3): `agent`+, o piso que o
  // `POST /api/v1/contacts/[id]/sem-interesse` cobra — a mesma régua da ficha.
  const podeMarcarSemInteresse = (user.is_platform_admin && !user.support) || roleAtLeast(activeOrg?.role, "agent");
  const localeDaData = useLocaleDeData();
  const t = useT();
  const contact = conversation?.contacts ?? null;
  const contactId = contact?.id ?? null;
  const [desfechoDraft, setDesfechoDraft] = useState<DesfechoDraft | null>(null);
  // A saída do filtro produz null enquanto o detalhe carrega. O rascunho não
  // some nessa lacuna; outra conversa/contato real o descarta, sem expô-lo.
  useEffect(() => {
    if (conversation && desfechoDraft && (conversation.id !== desfechoDraft.conversationId || contactId !== desfechoDraft.contactId)) setDesfechoDraft(null);
  }, [conversation, contactId, desfechoDraft]);


  const [enrichment, setEnrichment] = useState<(ProspectEnrichment & { collected_at: string }) | null>(null);
  const [enrichmentError, setEnrichmentError] = useState(false);
  const [personalizacao, setPersonalizacao] =
    useState<PersonalizacaoProspeccao | null>(null);
  const [leads, setLeads] = useState<LeadRow[] | null>(null);
  const [orders, setOrders] = useState<OrderRow[] | null>(null);
  const [activities, setActivities] = useState<ActivityRow[] | null>(null);
  const [demandas, setDemandas] = useState<DemandaRow[] | null>(null);
  const [fatos, setFatos] = useState<Array<{ id: string; headline: string; body: string }>>([]);
  const [historico, setHistorico] = useState<Array<{ id: string; desfecho: string; fechada_em: string }>>([]);
  const [anuncios, setAnuncios] = useState<{ origem: AnuncioDeOrigem | null; recente: AnuncioMaisRecente | null }>({ origem: null, recente: null });
  // A recusa de ofertas, decidida no servidor (`crm-summary`). `undefined` = ainda não
  // lida (ou a leitura falhou): nesse estado o botão NÃO aparece, para não oferecer
  // gravar uma recusa por cima de outra que a tela não conseguiu ver.
  const [recusaDeOfertas, setRecusaDeOfertas] = useState<SituacaoDaRecusaDeOfertas | undefined>(undefined);
  const [summaryContactId, setSummaryContactId] = useState<string | null>(null);
  /**
   * O TERCEIRO ESTADO. Antes existiam dois — carregando e "tem N itens" — e a
   * falha era traduzida para lista vazia, virando "Sem leads.": uma afirmação
   * sobre o NEGÓCIO feita em cima de um erro de leitura. Distinguir "não tem"
   * de "não consegui ler" é a diferença entre informar e mentir.
   */
  const [erro, setErro] = useState(false);
  /**
   * A RELEITURA QUE FALHA NÃO É MOTIVO PARA APAGAR A LEITURA QUE DEU CERTO (#4508).
   *
   * O efeito abaixo relê o resumo por vários motivos que NÃO trocam de contato
   * — recebeu mensagem, o dono mudou, o caso foi pausado, alguém apertou
   * "Tentar de novo". Com o REST lento, essa releitura estoura o tempo e o
   * `catch` zerava TODAS as seções: quem estava lendo o histórico de um cliente
   * via "Não consegui ler estes dados." em cada bloco, com o dado que já tinha
   * na mão indo embora junto. `desatualizado` diz a verdade oposta — o painel
   * continua mostrando a última leitura DESTE contato e AVISA que ela é velha.
   *
   * `erro` segue significando o outro caso, o único em que não há o que
   * mostrar: falhou e não há leitura anterior deste contato.
   */
  const [desatualizado, setDesatualizado] = useState(false);
  /**
   * De QUEM é a última leitura que deu certo — a memória que separa "releitura
   * do mesmo contato falhou" (mantém) de "troquei de contato e falhou" (apaga).
   *
   * `useRef`, e não estado: é lida dentro do `catch` do efeito, e virar
   * dependência faria o efeito rodar de novo só porque a leitura terminou — o
   * segundo pedido que este painel não pode fazer. Não é `summaryContactId`
   * pelo mesmo motivo: aquele é estado de RENDERIZAÇÃO (`summaryContactId ===
   * contactId` decide o que pintar), este é memória de execução.
   */
  const contatoLido = useRef<string | null>(null);
  const [tentativa, setTentativa] = useState(0);
  /**
   * Os ids de negócio da ÚLTIMA leitura — a régua para achar o negócio NOVO de
   * uma troca de funil (ver `load`). `procurarNovoNegocio` só liga quando o
   * diálogo "Levar para outro funil" fecha, para o diff não mexer na seleção
   * fora de uma troca.
   */
  const idsDeNegocioVistos = useRef<Set<string>>(new Set());
  const procurarNovoNegocio = useRef(false);

  /**
   * A LATERAL DESTA PESSOA (#3008) — semeada pelo servidor, trocada pelo
   * diálogo. Estado local e não `useState` por prop pura porque o "Salvar" já
   * devolve a lista GRAVADA no metadata: redesenhar pelo retorno é o que faz o
   * clique ter efeito imediato sem esperar a próxima carga do Inbox.
   */
  const [modulos, setModulos] = useState<ModuloDaLateral[]>(() => modulosIniciais ?? modulosPadrao());

  const [tagEditorOpen, setTagEditorOpen] = useState(false);
  const [leadDialogOpen, setLeadDialogOpen] = useState(false);
  const [tarefaDialogOpen, setTarefaDialogOpen] = useState(false);
  const [leadAtivoId, setLeadAtivoId] = useState<string | null>(null);
  const defaultPipeline = useDefaultPipeline(leadDialogOpen);

  useEffect(() => {
    if (leadDialogOpen && defaultPipeline.isError) {
      toast.error(t("Nenhum funil configurado nesta organização."));
      setLeadDialogOpen(false);
    }
  }, [leadDialogOpen, defaultPipeline.isError, t]);

  useEffect(() => {
    if (!contactId) {
      setLeads(null);
      setOrders(null);
      setActivities(null);
      setDemandas(null);
      setFatos([]); setHistorico([]);
      setAnuncios({ origem: null, recente: null });
      setLeadAtivoId(null);
      idsDeNegocioVistos.current.clear();
      procurarNovoNegocio.current = false;
      // Sem contato não há "leitura anterior deste contato" para preservar: a
      // memória morre junto com a tela, senão voltar para a MESMA pessoa depois
      // de sair da conversa mostraria o aviso de desatualizado sobre seções
      // vazias.
      contatoLido.current = null;
      return;
    }
    const controller = new AbortController();

    setErro(false);
    setDesatualizado(false);

    // Pela ROTA, não pelo cliente de navegador: o cookie de sessão é httpOnly,
    // então o supabase-js do browser não vê a sessão e consultava como `anon`
    // (medido: role=anon com gerente logado). Ver o cabeçalho da rota.
    async function load() {
      try {
        const r = await apiClient.get<{
          data: {
            enrichment?: (ProspectEnrichment & { collected_at: string }) | null;
            enrichment_error?: boolean;
            personalizacao?: PersonalizacaoProspeccao | null;
            leads: LeadRow[];
            orders: OrderRow[];
            activities: ActivityRow[];
            demandas: DemandaRow[];
            fatos?: Array<{ id: string; headline: string; body: string }>;
            historico?: Array<{ id: string; desfecho: string; fechada_em: string }>;
            anuncio_de_origem?: AnuncioDeOrigem | null;
            anuncio_mais_recente?: AnuncioMaisRecente | null;
            recusa_de_ofertas?: SituacaoDaRecusaDeOfertas;
          };
        }>(`/api/v1/contacts/${contactId}/crm-summary`, { signal: controller.signal });
        if (controller.signal.aborted) return;
        contatoLido.current = contactId;
        setSummaryContactId(contactId);
        setEnrichment(r.data.enrichment ?? null);
        setEnrichmentError(r.data.enrichment_error ?? false);
        setPersonalizacao(r.data.personalizacao ?? null);
        setLeads(r.data.leads);
        // A TROCA DE FUNIL cria um negócio que ESTE painel nunca viu, e o
        // diálogo reusado do Kanban não devolve o id dele. O negócio novo é o
        // que não estava na leitura anterior — e é ele que passa a ser o ATIVO,
        // como a issue pede. Um cancelamento (nada novo no resumo) não mexe na
        // seleção: o diff simplesmente não acha id novo.
        const idsAgora = new Set(r.data.leads.map((l) => l.id));
        if (procurarNovoNegocio.current) {
          const novo = r.data.leads.find((l) => !idsDeNegocioVistos.current.has(l.id));
          procurarNovoNegocio.current = false;
          if (novo) setLeadAtivoId(novo.id);
        }
        idsDeNegocioVistos.current = idsAgora;
        setOrders(r.data.orders);
        setActivities(r.data.activities);
        // `?? []` e não `?? null`: aqui a leitura DEU CERTO. Cair em `null`
        // faria a lista vazia se disfarçar do terceiro estado e o painel
        // mostraria esqueleto para sempre num contato sem demanda aberta —
        // que é o caso saudável.
        setDemandas(r.data.demandas ?? []);
        setFatos(r.data.fatos ?? []); setHistorico(r.data.historico ?? []);
        setAnuncios({ origem: r.data.anuncio_de_origem ?? null, recente: r.data.anuncio_mais_recente ?? null });
        setRecusaDeOfertas(r.data.recusa_de_ofertas);
      } catch {
        if (controller.signal.aborted) return;
        // ─── RELEITURA DO MESMO CONTATO QUE FALHOU: MANTÉM E AVISA (#4508) ──
        //
        // O que está na tela é deste contato e veio de uma leitura que deu
        // certo. Apagar aqui é trocar um problema de rede por perda de dados na
        // mão de quem atende — e é o que fazia o painel inteiro virar "Não
        // consegui ler estes dados." a cada solavanco da REST. Desatualizado e
        // dito em voz alta é melhor que sumido.
        if (contatoLido.current === contactId) {
          setDesatualizado(true);
          return;
        }
        // Falha NÃO vira lista vazia. Os dados ficam `null` e o painel diz que
        // não conseguiu ler — nunca que não há. Sem leitura anterior deste
        // contato não há o que preservar: apagar é o certo, e é o que impede o
        // CRM de um cliente aparecer na conversa de outro.
        // Apagou: não há mais leitura de ninguém na tela. Sem zerar, voltar ao
        // contato lido antes cairia no ramo de cima sobre seções vazias.
        contatoLido.current = null;
        setErro(true);
        setLeads(null);
        setOrders(null);
        setActivities(null);
        setDemandas(null);
        setFatos([]); setHistorico([]);
        setAnuncios({ origem: null, recente: null });
        setRecusaDeOfertas(undefined);
      }
    }

    void load();
    return () => {
      controller.abort();
    };
    // AS DUAS DEPS NOVAS SÃO O REFETCH DA TROCA DE COMANDO.
    //
    // Este painel não usa react-query: ele busca num `useEffect` e guarda em
    // `useState`, então `invalidateQueries` não o alcança — e os hooks de
    // claim/transfer/release/pausar invalidam só as chaves de conversa. Resultado
    // medido: as quatro atividades novas ("Assumiu a conversa" e irmãs) nasciam no
    // banco e a seção "Atividade" ao lado NUNCA as mostrava, porque `contactId` não
    // muda quando o dono muda e o painel fica montado o tempo todo.
    //
    // Depender do DADO que muda é mais honesto que um contador de invalidação:
    // `assigned_to_user_id` cobre assumir/transferir/liberar e `bot_silenced_until`
    // cobre pausar e devolver — que são exatamente os quatro gestos que geram linha.
  }, [contactId, contact?.is_anonymized, tentativa, conversation?.assigned_to_user_id, conversation?.bot_silenced_until, conversation?.service_revision, conversation?.current_demanda_id]);

  // Recarrega o resumo pelo MESMO caminho do "Tentar de novo": o efeito depende
  // de `tentativa`, então a demanda recém-marcada volta do servidor em vez de
  // ser apagada da lista no cliente. Sumir no otimismo esconderia uma escrita
  // que falhou depois — e escrita que parece ter dado certo é o defeito que
  // esta tela inteira combate.
  const recarregar = useCallback(() => setTentativa((n) => n + 1), []);

  /**
   * A troca de funil recarrega pelo MESMO caminho do "Tentar de novo" — este
   * painel não usa react-query, então `invalidateQueries` não o alcança — e
   * marca que um negócio novo pode ter nascido: `load` o elege como ativo.
   */
  const aoTrocarDeNegocio = useCallback(() => {
    procurarNovoNegocio.current = true;
    setTentativa((n) => n + 1);
  }, []);

  const tags = contact?.tags ?? [];
  const displayName = rotuloParaAEquipe(contact, t);

  // `erro` PRIMEIRO, e não é detalhe: as três listas voltam a `null` quando a
  // leitura falha, e este derivado lê `null` como "ainda não chegou". Sem esta
  // guarda o painel mostraria esqueleto para sempre e o estado de falha nunca
  // apareceria — o mesmo colapso de significados que criou o defeito original,
  // só que trocando "erro→vazio" por "erro→carregando".
  const sectionsLoading = useMemo(
    () =>
      !erro &&
      (summaryContactId !== contactId || (leads === null && orders === null && activities === null && demandas === null)),
    [erro, summaryContactId, contactId, leads, orders, activities, demandas],
  );

  /**
   * O negócio ATIVO do contato, se houver: a tarefa criada no inbox também o
   * aponta (#2818). `leadAtivoId` é o que o editor de leads marcou (o contato
   * pode ter vários negócios); sem escolha, o primeiro da lista, que é o que
   * `InboxLeadEditor` mostra como ativo.
   */
  const negocioAtivoId = leadAtivoId ?? leads?.[0]?.id ?? null;
  /**
   * O negócio ATIVO, a LINHA (não só o id): os atalhos do card (#3487) precisam
   * do `custom_fields` dele para `{{erp_id}}` e afins. Mesma escolha do
   * `InboxLeadEditor`, para os dois não apontarem para negócios diferentes na
   * mesma tela.
   */
  const negocioAtivo = (leads ?? []).find((l) => l.id === negocioAtivoId) ?? leads?.[0] ?? null;

  /**
   * RECOLHIDO (issue #3004): só o trilho, com o botão de expandir. Sem o
   * controle — o caso do `Sheet` do celular — o trilho não teria porta de volta,
   * então nesse caso o painel desenha inteiro, como sempre desenhou.
   */
  if (recolhido && onAlternarRecolhido) {
    return (
      <aside
        className="flex h-full flex-col items-center border-l border-border bg-background py-2"
        data-testid="inbox-painel-recolhido"
      >
        <BotaoDeRecolherDoPainel recolhido onAlternar={onAlternarRecolhido} />
      </aside>
    );
  }

  if (!conversation) {
    return (
      <aside className="relative flex h-full items-center justify-center border-l border-border p-4 text-center text-xs text-muted-foreground">
        {onAlternarRecolhido && (
          <div className="absolute top-2 right-2">
            <BotaoDeRecolherDoPainel recolhido={false} onAlternar={onAlternarRecolhido} />
          </div>
        )}
        {t("Selecione uma conversa para ver detalhes do contato.")}
      </aside>
    );
  }

  /**
   * O CONTEÚDO DE CADA MÓDULO DA LATERAL (#3008) — o mapa que a ordem e a
   * visibilidade escolhidas pela pessoa percorrem.
   *
   * Cada entrada leva o PRÓPRIO divisor: desligar "atividade" não pode deixar
   * um traço em pé separando o nada do nada. E a condição de DADO (sem contato,
   * sem permissão de carteira, contato anonimizado) continua dentro do módulo —
   * preferência decide o que a pessoa quer ver; dado decide o que existe.
   *
   * O `NewLeadDialog` fica FORA do mapa, montado sempre, porque o botão que o
   * abre mora no módulo Contato: se ele morasse junto do enriquecimento,
   * esconder "Sobre a empresa" faria o "Novo negócio" parar de abrir qualquer
   * coisa — defeito que só apareceria na lateral de quem configurou.
   */
  const conteudo: Record<IdModuloDaLateral, ReactNode> = {
    contato: (
      <section data-testid="inbox-contato">
        <h3 className="text-xs font-semibold text-text">
          {t("Contato")}
        </h3>
        <Card className="mt-2 space-y-2 p-3 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            {/* Nome longo sem espaço (#6269): o aside não rola mais para o lado,
                então o nome trunca com reticências e o `title` guarda o inteiro. */}
            <div className="min-w-0 truncate font-medium" title={displayName}>
              {displayName}
            </div>
            {/*
              O TIPO DO CONTATO (issue 3005, fatia 1): lido da COLUNA
              (`contacts.contact_type`, migration 0763), nunca da etiqueta
              `fornecedor` — mesma régua do selo "Pessoal" da ficha: remover a
              tag não pode apagar o que o banco diz. Só o fornecedor ganha selo
              porque cliente é o padrão; um selo em toda conversa não informa nada.
            */}
            {contact?.contact_type === "fornecedor" && (
              <Badge variant="secondary">{t("Fornecedor")}</Badge>
            )}
            {summaryContactId === contactId && recusaDeOfertas === "sem_interesse" && (
              <Badge variant="secondary">{t("Sem interesse em ofertas")}</Badge>
            )}
          </div>
          {contact?.phone_number && (
            <div className="text-xs text-muted-foreground">{phoneForDisplay(contact.phone_number)}</div>
          )}
          {/*
            OS ATALHOS DO CARD (#3487), logo abaixo do telefone — que é o dado
            que eles usam. `tel:` aqui é o caso (a) da issue: um clique disca no
            softphone do PABX, em vez de copiar o número e colar. Sem atalho
            configurado no funil, nada aparece; o espaçamento da `Card` não muda.
          */}
          <AtalhosDoNegocio
            atalhos={negocioAtivo?.atalhos}
            lead={negocioAtivo}
            contactId={contactId}
          />
          <div className="flex flex-wrap gap-2 pt-1">
            {contactId&&conversation?<Link className="underline" href={`/app/agenda?contato=${contactId}&conversa=${conversation.id}`}>{t("Marcar compromisso")}</Link>:null}
            <Button
              size="sm"
              variant="outline"
              className="h-11 px-2 text-xs lg:h-7"
              disabled={readonly || !contactId || (leadDialogOpen && defaultPipeline.isLoading)}
              onClick={() => setLeadDialogOpen(true)}
            >
              <Users size={12} className="mr-1" weight="regular" aria-hidden />
              {leadDialogOpen && defaultPipeline.isLoading ? t("Carregando…") : t("Novo negócio")}
            </Button>
            {contactId && podeCriarTarefa && (
              <Button
                size="sm"
                variant="outline"
                className="h-11 px-2 text-xs lg:h-7"
                disabled={readonly}
                onClick={() => setTarefaDialogOpen(true)}
              >
                <CalendarCheck size={12} className="mr-1" weight="regular" aria-hidden />
                {t("Nova tarefa")}
              </Button>
            )}
            {/*
              "MARCAR SEM INTERESSE" (decisão D3): o "não" que chegou por áudio, ligação ou
              outra conversa, marcado sem sair do Inbox. O mesmo componente da ficha (o
              texto da confirmação não diverge). Só com a recusa LIDA e ausente: com
              recusa de qualquer origem, ou sem conseguir ler, o botão não aparece.
              Depois de marcar, o painel relê o resumo (o negócio foi para Perdido).
            */}
            {contactId && !readonly && podeMarcarSemInteresse && !contact?.is_anonymized &&
              summaryContactId === contactId && !erro && recusaDeOfertas === null && (
                <BotaoMarcarSemInteresse contactId={contactId} compacto onMarcado={recarregar} />
              )}
            {contactId && (
              <Button asChild size="sm" variant="ghost" className="h-11 px-2 text-xs lg:h-7">
                <Link href={`/app/contacts/${contactId}`}>
                  {t("Ver contato")}
                  <ArrowRight size={12} className="ml-1" weight="regular" aria-hidden />
                </Link>
              </Button>
            )}
          </div>
        </Card>
      </section>
    ),

    /*
      TAGS DO CONTATO (#3008): bloco próprio, e não mais dentro do cartão do
      contato. A issue lista as tags do contato como um dos módulos que a
      pessoa escolhe mostrar — e um pedaço DENTRO de outro bloco não tem como
      ser desligado sozinho nem ordenado. As etiquetas e o botão que abre o
      editor continuam os mesmos (`ChipDeEtiqueta`, `ContactTagsEditor`), na
      mesma posição do fluxo: logo abaixo do contato.
    */
    /* O bloco de notas da equipe sobre o cliente — o mesmo campo
       "Observações da equipe" da aba Diagnóstico da ficha. */
    anotacoes: contactId && !contact?.is_anonymized ? (
      <>
        <AnotacoesDoCliente
          key={contactId}
          contactId={contactId}
          usuarioId={user.id}
          podeEditar={podeEditarValor && !readonly}
        />
        <Separator />
      </>
    ) : null,

    /*
      ETIQUETAS — AS DUAS FONTES NUM BLOCO SÓ (#5212, item 3).

      Eram dois módulos: "Tags do contato" (aba Resumo) e "Tags da conversa"
      (aba Negócio), com duas entradas no "Personalizar lateral" e dois lugares
      onde procurar a mesma informação. O item 3 da issue pede o contrário — um
      bloco com TODAS as etiquetas e um rótulo discreto dizendo de onde cada uma
      vem, porque ao tirar uma a pessoa precisa saber se está mexendo no
      cadastro do cliente (vale para todo o histórico) ou só nesta conversa.

      Nada se perdeu na fusão: os chips e o editor do contato continuam os
      mesmos (`ChipDeEtiqueta`, `ContactTagsEditor`, `contacts.tags`), o editor
      da conversa continua o mesmo (`ConversationTagsEditor`, que só aparece
      para quem pode escrever), e a ordem é a de antes: contato primeiro.
    */
    tags: (
      <section data-testid="inbox-tags" className="space-y-3">
        <div className="space-y-2">
          <h3 className="text-xs font-semibold text-text">{t("Do contato")}</h3>
          {tags.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {tags.map((tag) => (
                <ChipDeEtiqueta key={tag} tag={tag} className="h-4 px-1.5 text-xs" />
              ))}
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              className="h-11 px-2 text-xs lg:h-7"
              disabled={readonly || !contactId}
              aria-pressed={tagEditorOpen}
              onClick={() => setTagEditorOpen((v) => !v)}
            >
              <Tag size={12} className="mr-1" weight="regular" aria-hidden /> {t("Tags do contato")}
            </Button>
          </div>
          {tagEditorOpen && contactId && (
            // Contexto de PESSOA: a etiqueta vai para `contacts.tags` (#2979).
            <ContactTagsEditor entityId={contactId} orgId={conversation.organization_id} tags={tags} />
          )}
        </div>
        <Separator />
        {/* Sem permissão de escrita a fonte da conversa continua VISÍVEL (só
            não editável): o bloco é o mesmo, o que muda é o que ele oferece. */}
        {!readonly || (conversation.tags ?? []).length > 0 ? (
          <div className="space-y-2">
            <h3 className="text-xs font-semibold text-text">{t("Desta conversa")}</h3>
            {readonly ? (
              <div className="flex flex-wrap gap-1">
                {(conversation.tags ?? []).map((tag) => (
                  <ChipDeEtiqueta key={tag} tag={tag} className="h-4 px-1.5 text-xs" />
                ))}
              </div>
            ) : (
              <ConversationTagsEditor
                conversationId={conversation.id}
                orgId={conversation.organization_id}
                tags={conversation.tags ?? []}
              />
            )}
          </div>
        ) : null}
      </section>
    ),

    /* O BLOCO CARTEIRA NO PAINEL DO INBOX (#3026) — de quem é este cliente,
       respondido onde quem atende está. O componente é o MESMO da ficha
       (`CartaoDaCarteira`) e a gravação sai pela MESMA porta
       (`PATCH /api/v1/contacts/[id]/carteira` -> `fn_definir_carteira_do_cliente`).
       O piso do BLOCO é `agent`+ (`podeVerCarteira`), o mesmo da ficha: `viewer`
       não vê o bloco em vez de levar 403. */
    carteira: contactId && podeVerCarteira ? (
      <section data-testid="inbox-bloco-carteira">
        {/* No topo fixo o cartão é o COMPACTO (#5472, item 7): mesmo componente,
            mesma rota de gravação, sem o título e a frase explicativa. */}
        <CartaoDaCarteira contactId={contactId} compacto />
      </section>
    ) : null,

    anuncio:
      contactId && summaryContactId === contactId && !erro ? (
        <AnuncioDoContato contactId={contactId} origem={anuncios.origem} recente={anuncios.recente} />
      ) : null,

    "perfil-enriquecido": (
      <>
        <LeadEnrichment
          data={summaryContactId === contactId && !erro && !contact?.is_anonymized ? enrichment : null}
          loading={sectionsLoading}
          error={erro || (summaryContactId === contactId && enrichmentError)}
          onRetry={recarregar}
          sobrescritaVocabulario={personalizacao?.vocabulario ?? null}
        />
        <Separator />
      </>
    ),

    /* ANTES dos negócios de propósito (doutrina cap. 5): lead é o negócio,
       conversa é o canal, demanda é o que precisa acabar. Quem abre esta
       conversa está atendendo alguém que pediu alguma coisa — a primeira
       pergunta a responder é o que ainda está pendente, não quanto vale. */
    demandas: (
      <section data-testid="inbox-demandas">
        <h3 className="text-xs font-semibold text-text">
          {t("Demandas abertas")}
        </h3>
        {sectionsLoading ? (
          <Skeleton className="mt-2 h-14 w-full" />
        ) : demandas && demandas.length > 0 ? (
          <ul className="mt-2 space-y-1.5">
            {demandas.map((d) => {
              const semPasso = !d.proximo_passo;
              return (
                <li
                  key={d.id}
                  data-testid={semPasso ? "demanda-sem-proximo-passo" : "demanda-com-proximo-passo"}
                  className={cn(
                    "rounded-md border p-2 text-xs",
                    semPasso ? "border-warning-border bg-warning-bg/40" : "border-border",
                  )}
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="truncate font-medium">
                      {t(ESTADO_LEGIVEL[d.estado] ?? d.estado)}
                    </span>
                    <span className="shrink-0 tabular-nums text-muted-foreground">
                      {t("há {tempo}").replace("{tempo}", `${horasDesde(d.aberta_em)}h`)}
                    </span>
                  </div>
                  {/* O invariante 4 na frase, não só na cor: quem enxerga mal
                      cor precisa ler a mesma informação. */}
                  <div className={cn("mt-0.5", semPasso ? "font-medium" : "text-muted-foreground")}>
                    {d.proximo_passo === PROXIMO_PASSO_DA_MENSAGEM_NOVA
                      ? t("Responder à nova mensagem do cliente")
                      : (d.proximo_passo ?? t("Sem próximo passo definido"))}
                  </div>
                  {/* A SAÍDA. Sem ela esta seção só denunciava: o atendente via o
                      vazamento e tinha de sair da tela para resolver — peça que
                      só recebe é ilha pelo invariante 1. */}
                  {d.id === conversation.current_demanda_id && <Badge variant="outline">{t("Demanda vigente neste canal")}</Badge>}
                  {!readonly && <EncerrarDemanda
                    draft={desfechoDraft?.conversationId === conversation.id && desfechoDraft.contactId === contactId && desfechoDraft.demandaId === d.id ? desfechoDraft : null}
                    onAbrir={() => { if (contactId) setDesfechoDraft({ conversationId: conversation.id, contactId, demandaId: d.id, revision: d.revision, desfecho: "resolvida", salvando: false }); }}
                    onAlterar={(patch) => setDesfechoDraft((current) => current?.conversationId === conversation.id && current.contactId === contactId && current.demandaId === d.id ? { ...current, ...patch } : current)}
                    onFechar={() => setDesfechoDraft((current) => current?.conversationId === conversation.id && current.contactId === contactId && current.demandaId === d.id ? null : current)}
                    onPronto={recarregar}
                  />}
                  {semPasso && !readonly ? <MarcarProximoPasso demandaId={d.id} onPronto={recarregar} /> : null}
                </li>
              );
            })}
          </ul>
        ) : (
          <SemLista
            vazio="Nenhuma demanda aberta."
            erro={erro}
            onTentarDeNovo={() => setTentativa((n) => n + 1)}
          />
        )}
      </section>
    ),

    /* A TAREFA DO ATENDIMENTO (#2818): fica logo DEPOIS da demanda porque é
       dela que a tarefa pende — e traz o PRÓPRIO divisor. Sem demanda vigente,
       a seção mostra as tarefas abertas do contato (#4630). Só a demanda vigente AINDA ABERTA
       (`current_demanda_id` continua apontando depois de "Encerrar demanda"). */
    tarefas: (
      <>
        {/* O CHECKLIST DO CARD (#4717, FASE 1): o plano aplicado como lista
            única do negócio, com estado, autor e progresso. Vem ANTES da lista
            de tarefas porque é a visão do atendimento inteiro — a tarefa é o
            item dela. A seção se auto-oculta quando nenhum plano foi aplicado. */}
        <ChecklistDoCard leadId={negocioAtivoId} podeEditar={podeCriarTarefa} />
        <TarefasDaDemanda
          demandaId={demandas?.find((d) => d.id === conversation.current_demanda_id)?.id ?? null}
          contactId={contactId}
          leadId={negocioAtivoId}
          podeEditar={podeCriarTarefa}
        />
      </>
    ),

    /* O FOLLOW-UP NA CONVERSA (#3178): a seção se AUTO-OCULTA quando não há
       enrollment vivo nem fluxo ativo.

       INICIAR (#3746): o Atendente inscreve o cliente que ele atende. O piso e
       o escopo de posse são do SERVIDOR (`lib/carteira/posse.ts`), e a seção lê
       o resultado no `meta.pode_inscrever` do próprio GET — não há comparação de
       papel aqui.

       PARAR: o `POST .../[id]/cancel` continua `manager`+ — fora do recorte do
       #3746 —, e é a única régua de papel que sobra neste bloco. Ela é dita como
       tal, e não esconde a leitura de quem não pode parar. */
    followup: contactId && !contact?.is_anonymized ? (
      <>
        <FollowupDoContato
          key={contactId}
          contactId={contactId}
          conversationId={conversation?.id ?? null}
          somenteLeitura={Boolean(user.support)}
          podeParar={
            !readonly && ((user.is_platform_admin && !user.support) || roleAtLeast(activeOrg?.role, "manager"))
          }
        />
        <Separator />
      </>
    ) : null,

    memoria: (
      <>
        <section data-testid="inbox-memoria">
          <h3 className="text-xs font-semibold">{t("Memória do contato")}</h3>
          <p className="mt-1 text-xs text-muted-foreground">{t("Fatos duráveis registrados nas notas. Pendências pertencem à demanda vigente.")}</p>
          {!sectionsLoading && fatos.map((f) => <details key={f.id} className="mt-2 text-xs"><summary className="wrap-anywhere">{f.headline}</summary><p className="mt-1 whitespace-pre-wrap wrap-anywhere">{f.body}</p></details>)}
          {!sectionsLoading && fatos.length === 0 && <p className="mt-2 text-xs text-muted-foreground">{t("Nenhum fato durável registrado.")}</p>}
          {!sectionsLoading && historico.length > 0 && <div className="mt-3 text-xs"><h4>{t("Histórico encerrado — sem tarefas pendentes")}</h4>{historico.map((h) => <p key={h.id}>{t(DESFECHO_LEGIVEL[h.desfecho] ?? h.desfecho)}{h.fechada_em ? ` · ${shortDate(h.fechada_em, localeDaData)}` : ""}</p>)}</div>}
        </section>
        <Separator />
      </>
    ),

    /* O que os roteiros de atendimento coletaram (módulo opcional; desligado
       ou sem roteiro, não desenha nada). */
    roteiros: contactId && !contact?.is_anonymized ? (
      <RoteirosDoContato contactId={contactId} variante="painel" />
    ) : null,

    leads: (
      <section data-testid="inbox-campos-lead">
        {/* Auditoria de design (M4): "Sem negócios." na linha do título, menor,
            em vez de uma linha própria. */}
        <div className="flex items-baseline gap-2">
          <h3 className="text-xs font-semibold text-text">
            {t("Negócios recentes")}
          </h3>
          {!sectionsLoading && !erro && !(leads && leads.length > 0) && (
            <span className="text-[13px] text-muted-foreground max-lg:text-xs">{t("Sem negócios.")}</span>
          )}
        </div>
        {sectionsLoading ? (
          <Skeleton className="mt-2 h-14 w-full" />
        ) : leads && leads.length > 0 ? (
          /* `min-w-0`: o `fieldset` nasce com `min-width: min-content` (padrão
             do navegador) e repassaria para a `aside` a largura de qualquer
             conteúdo que não quebra linha (um título longo, um valor), e a
             coluna inteira rolaria de lado. */
          <>
          <fieldset disabled={readonly} className="min-w-0"><InboxLeadEditor
            leads={leads}
            selecionadoId={leadAtivoId}
            onSelecionar={setLeadAtivoId}
            onSalvo={recarregar}
            podeLevarParaOutroFunil={podeLevarParaOutroFunil}
            // Somente leitura (acompanhamento) também tira o campo e o botão de
            // venda: o bloco de vendas mora dentro deste fieldset.
            podeEditarValor={podeEditarValor && !readonly}
            moedaDaOrg={activeOrg?.currency ?? MOEDA_PADRAO}
            onTrocouDeNegocio={aoTrocarDeNegocio}
          /></fieldset>
          </>
        ) : erro ? (
          <SemLista
            vazio={t("Sem negócios.")}
            erro={erro}
            onTentarDeNovo={() => setTentativa((n) => n + 1)}
          />
        ) : null}
      </section>
    ),

    /* AS ÚLTIMAS COMPRAS (issue #3179): o que este cliente JÁ comprou —
       negócios ganhos em TODOS os funis. Em agência de viagens é a pergunta
       mais comum do atendimento ("para onde esse cliente já foi?"). */
    compras: contactId && !contact?.is_anonymized ? (
      <>
        <UltimasComprasDoContato contactId={contactId} />
        <Separator />
      </>
    ) : null,

    /* HOSPEDAGEM (módulo opcional Hotelaria, T7): a estadia do contato. O bloco
       some sozinho sem a capacidade `hotelaria` — o Separator vai junto. */
    hospedagem:
      contactId && !contact?.is_anonymized && capacidades.includes("hotelaria") ? (
        <HospedagemDoContato contactId={contactId} comSeparador />
      ) : null,

    pedidos: (
      <>
        <section data-testid="inbox-pedidos">
          <div className="flex items-baseline gap-2">
            <h3 className="text-xs font-semibold text-text">
              {t("Pedidos recentes")}
            </h3>
            {!sectionsLoading && !erro && !(orders && orders.length > 0) && (
              <span className="text-[13px] text-muted-foreground max-lg:text-xs">{t("Sem pedidos.")}</span>
            )}
          </div>
          {sectionsLoading ? (
            <Skeleton className="mt-2 h-14 w-full" />
          ) : orders && orders.length > 0 ? (
            <ul className="mt-2 space-y-1.5">
              {orders.map((o) => (
                <li
                  key={o.id}
                  className="flex items-center justify-between rounded-md border border-border p-2 text-xs"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1 truncate font-medium">
                      <Receipt size={11} weight="regular" aria-hidden />
                      {o.external_id ?? o.id.slice(0, 8)}
                    </div>
                    <div className="text-muted-foreground">
                      {o.status ?? "—"} · {formatMoney(o.total_cents, o.currency)}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          ) : erro ? (
            <SemLista vazio="Sem pedidos." erro={erro} onTentarDeNovo={() => setTentativa((n) => n + 1)} />
          ) : null}
        </section>
        <Separator />
      </>
    ),

    atividade: (
      <>
        <section data-testid="inbox-atividade">
          <h3 className="text-xs font-semibold text-text">
            {t("Atividade")}
          </h3>
          {sectionsLoading ? (
            <Skeleton className="mt-2 h-14 w-full" />
          ) : activities && activities.length > 0 ? (
            <ul className="mt-2 space-y-1.5">
              {activities.map((a) => (
                <li key={a.id} className="rounded-md border border-border p-2 text-xs">
                  {/* Rótulo do vocabulário único (activity-vocabulary), nunca o
                      tipo cru: a tela e o banco divergiram justamente por manter
                      duas listas. Marcador por ator, forma e não cor (§5). */}
                  <div className="flex items-center gap-1.5 font-medium">
                    <span
                      className={cn(
                        "h-2 w-2 shrink-0",
                        actorShape(a.actor_kind) === "filled" && "rounded-full bg-accent",
                        actorShape(a.actor_kind) === "ring" &&
                          "rounded-full border border-accent bg-surface",
                        actorShape(a.actor_kind) === "dashed" &&
                          "rounded-full border border-dashed border-border-strong",
                      )}
                      aria-hidden
                    />
                    {t(activityLabel(a.type))}
                  </div>
                  {a.reason && <div className="mt-0.5 truncate text-muted-foreground">{t(a.reason)}</div>}
                  {/* `wrap-anywhere`: o nome do token vem do operador (até 100
                      caracteres, sem espaço às vezes) e não pode empurrar o
                      painel para os lados (#5160). */}
                  <div className="text-muted-foreground wrap-anywhere">
                    {a.performed_by_name ??
                      (a.integracao ? autorDaIntegracao(a.integracao, t) : t(actorLabel(a.actor_kind)))}{" "}
                    · {shortDate(a.performed_at, localeDaData)}
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <SemLista vazio="Sem atividade." erro={erro} onTentarDeNovo={() => setTentativa((n) => n + 1)} />
          )}
        </section>
        <Separator />
      </>
    ),

    /* Perguntar ao acervo — a MESMA busca que a IA faz, com a origem de cada
       trecho. Colocada DEPOIS das seções de trabalho: é consulta, não é o que o
       atendente abre a conversa para fazer. */
    acervo: (
      <section data-testid="inbox-bloco-acervo">
        <h3 className="text-xs font-semibold">{t("Acervo")}</h3>
        <p className="mt-1 mb-2 text-xs text-muted-foreground">
          {t("Pergunte como a IA perguntaria — a resposta vem com a origem de cada trecho.")}
        </p>
        <AcervoSearch podeAbrirFonte={podeAbrirAcervo} />
      </section>
    ),
  };

  return (
    <aside className="flex h-full min-w-0 flex-col gap-4 overflow-x-hidden overflow-y-auto border-l border-border bg-background p-4">
      {/* A FAIXA DO ALTO (#3004/#3008): o recolher do painel, no mesmo lugar do
          recolher do menu da esquerda, e o botão que abre a personalização da
          lateral. `sticky` para não rolar para fora com o conteúdo, e o
          `-mx-4 -mt-4` esticam a faixa até as bordas do painel cancelando o
          padding do `<aside>`.

          A faixa existe MESMO sem `onAlternarRecolhido` (o `Sheet` do celular,
          que já tem o próprio gesto de fechar): é por ela que o painel do
          celular chega à personalização. Sem o controle de recolher, o espaço
          dele fica com um vazio — o botão de módulos não muda de lugar. */}
      {/*
        A CASCA (#5472, itens 7 a 10): topo fixo + quatro abas. Daqui para baixo
        nada mudou de conteúdo — o `conteudo` é o MESMO mapa de módulos do #3008,
        e a casca só decide em que aba cada um aparece. Ver
        `components/inbox/painel-do-contato-abas.tsx` e o mapa em
        `lib/inbox/abas-do-contato.ts`.
      */}
      <PainelDoContatoDesplegables
        topo={
          <div
            className="flex items-center justify-between gap-2 border-b border-border py-1"
            data-testid="inbox-cabecalho-do-painel"
          >
            <DialogoDosModulos modulos={modulos} capacidades={capacidades} onSalvos={setModulos} />
            {onAlternarRecolhido ? (
              <BotaoDeRecolherDoPainel recolhido={false} onAlternar={onAlternarRecolhido} />
            ) : (
              <span aria-hidden />
            )}
          </div>
        }
        identidade={
          <div data-testid="inbox-identidade-do-contato" className="flex items-center gap-2">
            {/*
              Avatar de INICIAIS: o painel não tem foto de contato (o CRM não
              guarda uma) e o mockup pede o círculo do avatar. Ele é decoração —
              `aria-hidden` —, e o nome ao lado é o texto que o leitor de tela lê.
            */}
            <span
              data-testid="inbox-avatar-do-contato"
              aria-hidden
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold text-muted-foreground"
            >
              {iniciaisDoNome(displayName)}
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold" title={displayName}>
                {displayName}
              </p>
              {contact?.phone_number && (
                <p className="truncate text-xs text-muted-foreground">
                  {phoneForDisplay(contact.phone_number)}
                </p>
              )}
            </div>
          </div>
        }
        aviso={
          /*
            O AVISO DA RELEITURA QUE FALHOU (#4508) — `role="status"` e não
            `alert`, pelo mesmo critério da faixa da lista (`ConversationList`):
            ele CONVIVE com o conteúdo, não substitui a tela. Aqui ele fica
            FORA do topo fixo, logo abaixo das abas: aviso que rola junto é
            aviso que some.
          */
          desatualizado ? (
            <div
              data-testid="painel-desatualizado"
              role="status"
              aria-live="polite"
              className="flex shrink-0 flex-col gap-1 rounded-md border border-warning-border bg-warning-bg/40 p-2 text-xs"
            >
              <p className="text-foreground">
                {t("A última leitura deste contato falhou. Os dados abaixo são da leitura anterior.")}
              </p>
              <Button size="sm" variant="outline" className="mt-1 self-start" onClick={recarregar}>
                {t("Tentar de novo")}
              </Button>
            </div>
          ) : null
        }
        modulos={modulos}
        conteudo={conteudo}
        destaque={
          negocioAtivo ? (
            <NegocioEmDestaque
              lead={negocioAtivo}
              moeda={activeOrg?.currency ?? MOEDA_PADRAO}
              onMovido={recarregar}
            />
          ) : null
        }
      />

      {/* Montado sempre, fora da ordem: o botão que o abre mora no módulo
          Contato, e ele não pode depender de outro módulo estar visível. */}
      {contactId && defaultPipeline.data && (
        <NewLeadDialog
          open={leadDialogOpen}
          onOpenChange={setLeadDialogOpen}
          pipelineId={defaultPipeline.data.pipeline.id}
          stages={defaultPipeline.data.stages}
          // #3038: mesmo recorte do funil — os campos exigidos pela etapa vão
          // no `settings` do funil padrão que este painel já carregou.
          settings={defaultPipeline.data.pipeline.settings}
          contactId={contactId}
          onCreated={() => {
            setLeadAtivoId(null);
            recarregar();
          }}
        />
      )}

      {contactId && tarefaDialogOpen && (
        <NovaTarefaDaConversa
          contactId={contactId}
          leadId={negocioAtivoId ?? null}
          demandaId={demandas?.find((d) => d.id === conversation.current_demanda_id)?.id ?? null}
          responsavelPadrao={user.id}
          aoFechar={() => setTarefaDialogOpen(false)}
        />
      )}

    </aside>
  );
}
