/**
 * Domain types for Contacts (EPIC-05).
 * Mirror the verified `contacts` schema (see CLAUDE.md / Spec 05).
 */
import type { ContactType } from "@/lib/schemas/contacts";

/** Vocabulários da Spec 31 (migration 9043): o banco recusa outro valor. */
export type TipoDeTelefone = "fixo" | "celular" | "outro";
export type WhatsappDoTelefone = "sim" | "nao" | "nao_sei";
export type OrigemDoTelefone = "manual" | "fusao" | "importacao" | "prospeccao" | "whatsapp";

/**
 * Um telefone extra da ficha, como a API o devolve (`GET /api/v1/contacts/{id}`).
 * O `wa_lid` NÃO vai na API: é identificador interno do WhatsApp daquele número.
 */
export interface TelefoneExtra {
  id: string;
  phone_number: string;
  type: TipoDeTelefone;
  whatsapp: WhatsappDoTelefone;
  label: string | null;
  origin: OrigemDoTelefone;
  created_at: string;
}

export interface Contact {
  id: string;
  organization_id: string;
  name: string | null;
  display_name: string | null;
  /**
   * Origem da foto de perfil (migration 9663): 'whatsapp' = baixada pelo cron
   * de refresh (padrão de todo contato), 'manual' = enviada pela equipe.
   * A ficha mostra o selo "Enviada pela equipe" só neste segundo caso: a foto
   * do WhatsApp é a que o cliente escolheu, a manual é decisão da operação.
   */
  avatar_source?: "whatsapp" | "manual" | null;
  /** Versão da foto: muda a cada envio, refresh, remoção e anonimização. A ficha versiona a URL por ela. */
  avatar_updated_at?: string | null;
  /** Nome salvo na agenda do celular. SÓ A EQUIPE vê (`rotuloParaAEquipe`); nunca vai em mensagem. */
  address_book_name?: string | null;
  // Endereço da pessoa física (issue 3494), espelhando `companies`.
  zip_code?: string | null;
  street?: string | null;
  number?: string | null;
  complement?: string | null;
  district?: string | null;
  city?: string | null;
  state?: string | null;
  email: string | null;
  email_normalized: string | null;
  phone_number: string | null;
  /**
   * Spec 31 (B1): tipo e WhatsApp do número PRINCIPAL. Opcionais porque a
   * resposta da API e o cache de telas antigas podem não trazer os campos.
   */
  phone_type?: TipoDeTelefone | null;
  phone_whatsapp?: WhatsappDoTelefone | null;
  /**
   * #4242, item 2: o rótulo do número PRINCIPAL (o mesmo campo dos extras).
   * "Tornar principal" o traz do extra promovido; sem ele o rótulo sumia.
   */
  phone_label?: string | null;
  /** Spec 31 (B1): os telefones extras da ficha, `[]` quando não há nenhum. */
  additional_phones?: TelefoneExtra[];
  /** Se a ficha tem CPF. O valor não sai pela API: é pedido à parte, por quem pode. */
  cpf_available: boolean;
  birthdate: string | null;
  is_blocked: boolean;
  blocked_reason: string | null;
  /** Spec 21: vida pessoal — escondido da operação e inutilizado para envio. */
  is_personal: boolean;
  /**
   * Issue 3005: o papel do contato — `cliente` (default do banco) ou
   * `fornecedor`. Separado de `is_personal` de propósito: fornecedor conversa
   * normalmente e NÃO entra no predicado de stop do envio.
   * Opcional: resposta em cache/legado pode não trazer o campo.
   */
  contact_type?: ContactType;
  /**
   * Issue 2379: marca PERMANENTE "sempre atendimento humano". A IA nunca
   * responde este contato e a devolução (manual ou automática) não a desfaz.
   * Separada de `force_human`, que é a trava de handoff e continua temporária.
   */
  ai_opt_out: boolean;
  is_anonymized: boolean;
  anonymized_at: string | null;
  is_merged_into: string | null;
  merged_at: string | null;
  /** Pessoa B2B (people.id); null = identidade só operacional (WhatsApp). */
  person_id?: string | null;
  consent: Record<string, unknown>;
  tags: string[];
  source: string;
  source_metadata: Record<string, unknown>;
  custom_fields: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  last_activity_at: string | null;
  /**
   * "Cliente desde": a data do primeiro horário que conta — o dia em que se combinou, ou o dia do atendimento quando ele for mais antigo —, nunca uma data futura.
   * É `min(least(created_at, starts_at))` dos agendamentos que contam — as duas
   * metades do `least`, e não só uma: chamar isto de "início do primeiro
   * agendamento" é falso sempre que o horário é futuro (o caso comum de quem
   * acabou de marcar), e chamar de "o dia em que se combinou" é falso no
   * histórico importado, que é a razão de a coluna existir.
   *
   * Mantido só com `settings.crm.cliente_pela_agenda` ligado; desligado fica
   * congelado, e aí nenhuma TELA o mostra (`ActiveOrg.cliente_pela_agenda`) —
   * o export de LGPD e esta API continuam levando o valor congelado, porque é
   * dado guardado. A tag `cliente` é etiqueta de trabalho, removível à mão.
   *
   * Derivado por trigger, e isso é do BANCO: um BEFORE UPDATE em `contacts`
   * recusa (42501) a escrita de sessão nesta coluna. Não entra no PATCH.
   */
  first_service_at: string | null;
  /**
   * Derivado (não é coluna): a conversa mais recente deste contato — atalho para o inbox.
   * Ausente é normal: contato criado à mão pode nunca ter conversado.
   */
  conversa?: {
    id: string;
    preview: string | null;
    last_message_at: string | null;
    unread: number;
  };
}

/**
 * Polymorphic timeline item — surface from `crm_lead_activities`.
 * `source_module` is text (whatsapp | crm | nuvemshop | ai | system | ...).
 */
export interface TimelineItem {
  id: string;
  /**
   * Declarado porque a rota SEMPRE pediu esta coluna. O tipo é que omitia — e
   * omissão em contrato de borda não é neutra: some do portão de exaustividade
   * e vira campo que ninguém sabe que existe.
   */
  organization_id: string;
  lead_id: string;
  contact_id: string | null;
  source_module: string;
  source_id: string | null;
  type: string;
  payload: Record<string, unknown>;
  metadata: Record<string, unknown>;
  performed_at: string;
  performed_by_user_id: string | null;
  /** 0071 — quem agiu, por quê e com base em quê. */
  actor_kind?: string | null;
  actor_agent_id?: string | null;
  reason?: string | null;
  evidence?: Record<string, unknown> | null;
}

/**
 * A linha COM o ator resolvido para exibição.
 *
 * Tipo separado de propósito: `actor_agent_name` e `actor_user_name` NÃO são
 * colunas — são join feito na rota. Se morassem em `TimelineItem`, o portão de
 * exaustividade (TIMELINE_COL_LIST) exigiria pedi-los no SELECT e reprovaria
 * com razão. Coluna e derivado são coisas diferentes e o tipo diz qual é qual.
 */
export interface TimelineItemView extends TimelineItem {
  actor_agent_name?: string | null;
  actor_user_name?: string | null;
}
