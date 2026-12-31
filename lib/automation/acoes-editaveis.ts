/** Ações com edição assistida no designer. A rota e o validador usam a mesma lista. */
export const TIPOS_DE_ACAO_EDITAVEIS = [
  "create_or_move_lead",
  "send_whatsapp_message",
  "send_email",
  "send_ai_message",
  "add_tag",
  "assign_owner",
  "call_webhook",
  "start_message_flow",
  "create_task",
  "apply_task_plan",
  "set_lead_date_field",
  "notify_team",
] as const;

export type TipoDeAcaoEditavel = (typeof TIPOS_DE_ACAO_EDITAVEIS)[number];

const TIPOS = new Set<string>(TIPOS_DE_ACAO_EDITAVEIS);

export function acaoEhEditavel(tipo: string): tipo is TipoDeAcaoEditavel {
  return TIPOS.has(tipo);
}
