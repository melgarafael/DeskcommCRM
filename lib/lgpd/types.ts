/**
 * LGPD domain types for DeskcommCRM.
 * Mapped from docs/specs/01-spec-platform-base.md §8.1 and Spec 06 §5.6.
 */

/**
 * Os TRÊS valores que o banco aceita — `lgpd_requests_request_type_check`.
 *
 * A UI e as rotas usavam `customer_redact`/`customer_data_request`, que o CHECK
 * REJEITA: todo pedido criado com esse vocabulário estourava no INSERT, e o
 * filtro por tipo na tela nunca casava com nada. Se for preciso renomear, o
 * caminho é migration primeiro, este tipo depois — nunca só aqui.
 */
export type LgpdRequestType = "data_request" | "redact" | "store_redact";

/** Rótulo em pt-BR — fonte única, para as cinco telas não divergirem. */
export const LGPD_REQUEST_TYPE_LABELS: Record<LgpdRequestType, string> = {
  data_request: "Solicitação de dados",
  redact: "Anonimização cliente",
  store_redact: "Anonimização tenant",
};

export type LgpdScope = "contact" | "tenant";

export type LgpdRequestStatus =
  | "received"
  | "processing"
  | "completed"
  | "failed"
  | "pending_review"
  /** Uma pessoa recusou o pedido, com motivo (#6680). Terminal: nada mais o processa. */
  | "refused";

/**
 * Os estados em que o pedido terminou: não alarma prazo e nenhum worker o
 * processa. Fonte única para o aviso de prazo e para as guardas dos workers.
 */
export const STATUS_ENCERRADOS: readonly LgpdRequestStatus[] = ["completed", "failed", "refused"];

/**
 * Um pedido pode ser recusado só enquanto NENHUMA passada o executou — a
 * anonimização é irreversível, e recusar o que já rodou mentiria no registro.
 *
 * O fato é `status = 'received' AND attempts = 0`. Toda execução, nos dois
 * workers, passa antes de qualquer efeito pelo claim que soma 1 a `attempts`;
 * só a aprovação o zera, e junto com `processing`. Nem `error_message` nem
 * `result`/`completed_at` servem: o worker sobrescreve o primeiro a cada
 * passada, e o caminho de erro volta o pedido a `received` sem gravar os
 * outros depois de passos já feitos (#6738, 2ª revisão).
 *
 * Custo declarado: o `store/redact` retido pela trava da reinstalação recente
 * (`pending_review`, já com tentativa) não é recusável — não há fato que separe
 * a passada que parou na trava da que executou antes de cair nela. A saída dele
 * é a issue da opção B.
 *
 * Nunca o que uma pessoa já APROVOU (`request_payload.aprovacao_manual`).
 * A rota confere o MESMO fato no `where` do update (`RECUSAVEL`).
 */
export const RECUSAVEL = { status: "received", attempts: 0 } as const;

export function podeSerRecusado(pedido: { status: string; attempts: number; request_payload: unknown }): boolean {
  const payload = pedido.request_payload as { aprovacao_manual?: unknown } | null;
  if (payload?.aprovacao_manual === true) return false;
  return pedido.status === RECUSAVEL.status && pedido.attempts === RECUSAVEL.attempts;
}

export interface LgpdRequest {
  id: string;
  organization_id: string;
  request_type: LgpdRequestType;
  /** Origin channel that triggered the request. */
  source: "nuvemshop" | "admin_panel" | "api";
  /** Internal contact id (may be null if contact not yet in CRM — L-03). */
  contact_id: string | null;
  /** Nuvemshop customer id or other external platform identifier. */
  external_customer_id: string | null;
  status: LgpdRequestStatus;
  attempts: number;
  received_at: string; // ISO 8601 UTC
  due_at: string; // ISO 8601 UTC
  completed_at: string | null;
  /** Raw webhook payload + context. PII stored here, never in audit log. */
  request_payload: Record<string, unknown>;
  result: Record<string, unknown> | null;
  error_message: string | null;
  cascaded_to: Record<string, unknown> | null;
  /** Whether this request is high-priority (drives early SLA alarms). */
  emergency: boolean;
  /** Scope of the request: 'contact' (single customer) or 'tenant' (full store uninstall). */
  scope: LgpdScope;
  created_at: string;
  updated_at: string;
}
