/**
 * Os motivos que a PAUSA EXPLÍCITA do automático grava em
 * `conversations.last_handoff_reason` (`pausarIaHandler`, pela tela ou por token).
 * Moram em `lib/` porque o menu de atendimento, que é puro, precisa distingui-los
 * de uma passagem: pausa explícita nunca é silêncio que o menu possa ignorar.
 *
 * Canônicos em português; quem traduz é a LEITURA da timeline.
 */
export const MOTIVO_PAUSA_HUMANA = "Automático pausado pelo atendente";
export const MOTIVO_PAUSA_INTEGRACAO = "Automático pausado pela integração";
