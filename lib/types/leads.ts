import type { AnexosDoCampoNoCard } from "@/lib/kanban/anexos-no-card";
import type { ScoreBand } from "@/lib/kanban/score-band";
import type { ResumoDasTarefas } from "@/lib/tarefas/tipos";

/**
 * Canonical Lead shape returned by the `/api/v1/leads/*` endpoints.
 * Mirrors `crm_leads` columns (Spec 04 §schema). Status transitions go through
 * the DB trigger `fn_crm_lead_close_on_stage` — the API never sets `status`
 * directly (P-02).
 */
export type LeadStatus = "open" | "won" | "lost";

/**
 * 0070 — o dono do negócio é humano ou agente de IA (mesmo padrão de
 * `conversations.assignee_kind`, 0032). `null` = sem dono.
 */
export type OwnerKind = "user" | "ai" | null;

/**
 * Identidade do agente dono, resolvida no servidor e anexada ao lead pela rota
 * do board. **Não é coluna** de `crm_leads`.
 *
 * Por que viaja com o lead em vez de sair de uma lista de agentes: "quem PODE
 * receber um lead" (picker — só agente ativo) e "quem É o dono deste lead"
 * (exibição — qualquer agente, inclusive desativado ou arquivado) são perguntas
 * diferentes. Resolver a segunda pela primeira faz o dono ficar anônimo no dia
 * em que alguém desativa o agente.
 */
export interface LeadOwnerAgent {
  id: string;
  name: string;
  /** Versão publicada no momento da leitura — nunca congelada no lead. */
  version_number: number | null;
}

export interface Lead {
  id: string;
  organization_id: string;
  pipeline_id: string;
  stage_id: string;
  contact_id: string | null;
  title: string;
  description: string | null;
  status: LeadStatus;
  lost_reason: string | null;
  /**
   * #4191 — a classificação HUMANA do negócio como não comercial. `nao_comercial_em`
   * é a coluna que DECIDE (nula = comercial, o estado de sempre); `motivo` e `por`
   * são o lastro de por quê e quem. Opcionais porque nem toda leitura pede as
   * três — a ficha do negócio pede, e o quadro as entrega no contrato.
   */
  nao_comercial_em?: string | null;
  nao_comercial_motivo?: string | null;
  nao_comercial_por?: string | null;
  position_in_stage: number;
  /**
   * O VALOR ÚNICO do contrato — setup, implantação, matrícula (fatia 1 da
   * #3602). Continua sendo a MESMA coluna de sempre: negócio que só preenche
   * este campo fica idêntico ao que era antes da recorrência existir.
   */
  value_cents: number | null;
  /**
   * 9450: `true` quando há ao menos uma venda registrada e `value_cents` é
   * mantido pelo gatilho como a soma das vendas na moeda do negócio.
   */
  valor_pelas_vendas?: boolean;
  /**
   * A MENSALIDADE (fatia 1 da #3602), separada do valor único de propósito.
   * Somar os dois num número só é o defeito que a issue descreve: ninguém
   * sabe quanto entra todo mês e o contrato perde o tamanho real.
   */
  recurring_value_cents?: number | null;
  /** Periodicidade da recorrência — a v1 conhece `monthly` (`valor-recorrente.ts`). */
  recurring_period?: "monthly" | null;
  /** Duração em meses; `null` = sem prazo (diferente de "12 meses"). */
  recurring_months?: number | null;
  currency: string | null;
  owner_user_id: string | null;
  /** 0070: quem é dono do negócio — humano, agente de IA, ou ninguém. */
  owner_kind: OwnerKind;
  /** 0070: identidade do agente dono (ai_agents.id), nunca a versão. */
  owner_agent_id: string | null;
  /** Derivado (não é coluna): quem é o agente dono — ver LeadOwnerAgent. */
  owner_agent?: LeadOwnerAgent | null;
  /**
   * Derivado (não é coluna): o NOME do responsável humano, resolvido no
   * servidor por quadro, nunca por card (`lib/kanban/nome-do-dono.ts`).
   * `null` = olhei e não há nome utilizável; ausente = não resolvido (sem
   * service role, ou resposta de mutação). Os dois caem no rótulo anterior.
   * Só o nome: nunca e-mail ou `user_metadata` (LGPD).
   */
  owner_user_name?: string | null;
  /** Derivado: `true` quando o responsável humano não está mais na equipe. */
  owner_user_removed?: boolean;
  /**
   * Derivado (não é coluna): a próxima ação que o agente propôs para o CONTATO,
   * já roteada para o negócio ativo dele. Ver lib/leads/next-action.ts — só
   * aparece quando o roteamento é inequívoco.
   */
  next_action?: { label: string; seq: number; proposed_at: string } | null;
  /**
   * Derivado (não é coluna): o score vem de `crm_lead_scores` por LEFT JOIN.
   *
   * Ausente é estado LEGÍTIMO (sinal insuficiente, cenário 17) — por isso LEFT
   * e não INNER: um INNER apagaria do board justamente os leads sem sinal, que
   * são os que mais precisam de atenção humana.
   */
  /**
   * Derivado (não é coluna): a conversa mais recente do CONTATO deste negócio,
   * com a última mensagem — o atalho do quadro para o inbox.
   *
   * Ausente é estado LEGÍTIMO e comum: lead criado à mão ou por webhook não tem
   * contato, e contato sem conversa existe. O card precisa saber a diferença
   * entre "não há conversa" e "ainda não carregou": a rota do quadro devolve
   * `null` para contato SEM conversa (o card mostra "Abrir conversa", #1993) e
   * deixa ausente (`undefined`) para lead sem contato. Nunca um objeto vazio.
   */
  conversa?: {
    id: string;
    /** O que a lista do inbox mostra: última mensagem, já truncada na origem. */
    preview: string | null;
    last_message_at: string | null;
    unread: number;
    /**
     * O número por onde a conversa entrou (#5469) — a fonte da cor do rótulo no
     * card do funil. Opcional porque resposta antiga em cache não o traz: sem
     * ele o card simplesmente não mostra o rótulo, como antes.
     */
    channel_session_id?: string | null;
  } | null;
  score?: {
    probability: number;
    reason: string;
    /** A faixa PERSISTIDA. A UI não a recalcula — ver lib/kanban/score-band.ts. */
    band: ScoreBand;
    factors: Array<{ pontos: number; frase: string; ancora?: { kind: string; id: string } }>;
    at: string | null;
  } | null;
  assigned_at: string | null;
  last_activity_at: string | null;
  /**
   * 0071: quando o lead ENTROU no estágio atual. Carimbado por trigger.
   *
   * É o relógio de "tempo no estágio" (`hoursInStage` do card do Kanban) e
   * nada mais: `last_activity_at` é tempo SEM RESPOSTA, que é outra pergunta.
   * Nullable porque a coluna é `timestamptz` sem `not null` — o backfill da 0071
   * cobriu o que existia, mas lead escrito fora do trigger pode vir nulo.
   */
  stage_changed_at: string | null;
  expected_close_date: string | null;
  closed_at: string | null;
  source: string;
  source_metadata: Record<string, unknown>;
  external_id: string | null;
  custom_fields: Record<string, unknown>;
  /**
   * A FATURAÇÃO DO NEGÓCIO (issue #6420, fatia 1): a quem a venda é faturada —
   * `contact` (o próprio contato, o padrão) ou `company` — e os dados fiscais
   * da empresa, separados da morada de entrega. Opcionais no tipo porque
   * leituras antigas do quadro nem sempre trazem as colunas.
   */
  billing_to?: "contact" | "company" | null;
  billing_company_name?: string | null;
  billing_tax_id?: string | null;
  billing_address?: string | null;
  billing_address_same_as_delivery?: boolean;
  tags: string[];
  /**
   * Derivado (não é coluna): os marcadores do CONTATO deste negócio.
   *
   * O produto tem DUAS caixas de marcador e elas não são a mesma: `tags`, acima,
   * é do negócio e se escreve em "Editar negócio"; esta é da pessoa, e se escreve
   * no Inbox e na ficha — é a que a campanha lê. O quadro precisa das duas para
   * o filtro não mentir, e por não ser coluna ela é opcional: um negócio sem
   * contato (criado à mão ou por webhook) simplesmente não tem.
   */
  contact_tags?: string[];
  /**
   * Derivado (não é coluna): telefone, e-mail e links (Instagram, site, Google
   * Meu Negócio…) do CONTATO deste negócio — o que o card do funil mostra sem
   * abrir o dossiê. Ausente quando o negócio não tem contato, o contato foi
   * anonimizado (LGPD) ou o campo está vazio: o payload do quadro não engorda.
   * Os links vêm de `contacts.custom_fields` (`lib/leads/links-de-contato.ts`),
   * já validados — só http/https.
   */
  contact_phone?: string;
  contact_email?: string;
  contact_links?: Array<{ tipo: string; href: string }>;
  /**
   * Derivado (não é coluna): o contato tem foto de perfil guardada
   * (`contacts.avatar_storage_path`, mantida pelo cron `contact-avatars`). O
   * caminho do arquivo NÃO sai no payload — o card pede a imagem a
   * `/api/v1/contacts/[id]/avatar`, a mesma rota da lista do Inbox. Ausente
   * quando não há foto ou o contato foi anonimizado (LGPD).
   */
  contact_has_avatar?: true;
  /**
   * Derivado (não é coluna), SÓ para token de módulo sem a área `contatos`: o nome do contato, lido para o
   * filtro de texto livre (`lib/modulo/redigir-contato.ts`) e anulado em seguida. Sessão e módulo com
   * `contatos` nunca recebem estes campos (o nome que a sessão vê é `contact_label`, abaixo).
   */
  contact_name?: string;
  contact_display_name?: string;
  /**
   * Derivado (não é coluna): o nome do CONTATO como o card o mostra (`nomeDoContato`: `name`, depois
   * `display_name`; nunca o nome da agenda do celular, nunca identificador técnico). Ausente quando não há
   * contato, o contato foi anonimizado ou não tem nome apresentável. Vale para toda instalação; token de
   * módulo sem `contatos` recebe `null` (`lib/modulo/redigir-contato.ts`).
   */
  contact_label?: string;
  /**
   * Derivado (não é coluna): o nome da EMPRESA do contato (`trade_name || legal_name`), só com o módulo
   * Empresas e pessoas (`crm_b2b`) ligado. Ausente nos demais casos.
   */
  contact_company_name?: string;
  /**
   * Derivado (não é coluna): os marcadores das CONVERSAS do contato deste
   * negócio — a terceira caixa, "Tags da conversa" no painel do Inbox, onde a
   * IA também escreve. União de TODAS as conversas do contato, não só da mais
   * recente. Filtrar por ela é decisão do dono (doc 40, item 7, 19/09).
   */
  conversation_tags?: string[];
  /**
   * Derivado (não é coluna): as tarefas EM ABERTO presas a este negócio
   * (`crm_tasks.lead_id`), e quantas delas já passaram do prazo — o selo do
   * card do quadro. Ausente quando não há nenhuma em aberto: o payload do
   * quadro não engorda com `{ abertas: 0 }` em todo card. Ver
   * `lib/kanban/tarefas-no-quadro.ts`.
   */
  tarefas?: ResumoDasTarefas;
  /**
   * Derivado (não é coluna): o que os campos `file` do funil TÊM neste negócio
   * — o bloco que o card desenha sem abrir o dossiê (#2829, fatia 1).
   *
   * Um item por campo DECLARADO no funil, inclusive os vazios (`total: 0`): o
   * operador criou o campo e precisa ver que falta documento. Ausente por
   * inteiro quando o funil não declara nenhum campo `file` — o payload do quadro
   * não engorda para quem não usa o recurso. Ver
   * `lib/kanban/anexos-no-card.ts`.
   */
  anexos?: AnexosDoCampoNoCard[];
  created_at: string;
  updated_at: string;
  created_by_user_id: string | null;
}
