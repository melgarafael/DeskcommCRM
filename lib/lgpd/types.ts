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
 * A regra geral é `status = 'received' AND attempts = 0`. Toda execução, nos
 * dois workers, passa antes de qualquer efeito pelo claim que soma 1 a
 * `attempts`; só a aprovação o zera, e junto com `processing`.
 *
 * A exceção é o `store/redact` que a trava da reinstalação recente levou a
 * `pending_review` (`error_message = 'store_redact_reinstalacao_recente'`):
 * a passada que PARA na trava não fez nenhum efeito, mas já tinha uma
 * tentativa no claim. Depois da trava e ANTES do primeiro efeito colateral
 * (`desconectarNuvemshop`/`anonimizarPedidosDaNuvemshop`), o worker grava
 * `execucao_iniciada_em`: coluna nula na trava comprova que nenhuma passada
 * executou; coluna preenchida (inclusive em pedido anterior à migration, que
 * o backfill marcou) comprova que pelo menos uma passada já cruzou o ponto
 * sem volta. A recusa aceita esse `pending_review` só com a coluna nula, sem
 * `request_payload.aprovacao_manual === true`, com o mesmo tipo/motivo e com
 * `attempts = 1`: a passada que parou na trava tem de ter sido a única. A
 * marca só prova o que o worker que a conhece fez; um pedido tentado mais de
 * uma vez fica para a revisão humana (na dúvida, `pending_review`).
 *
 * A marca é coluna, não chave de `request_payload`: os routes e o worker
 * reescrevem o payload por leitura-modificação-escrita, então uma chave
 * poderia ser apagada ou sobrescrita por uma escrita concorrente; a coluna
 * só tem escrita do próprio worker, depois da trava, e nenhum endpoint a
 * limpa. Um pedido que já executou e cujo retry depois cai na trava mantém a
 * marca (os dois casos seguem distinguíveis; #6738, 2ª revisão).
 *
 * Nunca o que uma pessoa já APROVOU (`request_payload.aprovacao_manual`).
 * A rota confere o MESMO fato no `where` do update (`RECUSAVEL` e
 * `RECUSAVEL_NA_TRAVA`, inclusive `execucao_iniciada_em is null` e
 * `request_payload` sem `aprovacao_manual: true`).
 */
export const RECUSAVEL = { status: "received", attempts: 0 } as const;

export const RECUSAVEL_NA_TRAVA = {
  status: "pending_review",
  request_type: "store_redact",
  error_message: "store_redact_reinstalacao_recente",
  attempts: 1,
} as const;

export function podeSerRecusado(pedido: {
  status: string;
  attempts: number;
  request_type: string;
  error_message: string | null;
  execucao_iniciada_em: string | null;
  request_payload: unknown;
}): boolean {
  const payload = pedido.request_payload as { aprovacao_manual?: unknown } | null;
  if (payload?.aprovacao_manual === true) return false;
  if (pedido.status === RECUSAVEL.status && pedido.attempts === RECUSAVEL.attempts) return true;
  return (
    pedido.status === RECUSAVEL_NA_TRAVA.status &&
    pedido.request_type === RECUSAVEL_NA_TRAVA.request_type &&
    pedido.error_message === RECUSAVEL_NA_TRAVA.error_message &&
    pedido.attempts === RECUSAVEL_NA_TRAVA.attempts &&
    pedido.execucao_iniciada_em === null
  );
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
  /** Instante em que a passada do worker cruzou a trava e iniciou efeitos (#6741); nulo = nenhuma execução. */
  execucao_iniciada_em?: string | null;
  created_at: string;
  updated_at: string;
}
