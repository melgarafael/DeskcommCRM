/**
 * Rótulos legíveis para os códigos de `followup_enrollments.cancel_reason` (#7533).
 *
 * Os códigos crus gravados pelo envio barrado (`lib/followup/desfecho-do-veto.ts`)
 * e pelo encerramento manual ou limite de etapas viram frases claras para quem
 * opera. Motivos fora desta tabela (inclusive os já gravados como frase) seguem
 * aparecendo como foram gravados.
 */
export const MOTIVOS_DE_ENCERRAMENTO = {
  ai_opt_out: "Contato marcado como sempre atendimento humano.",
  contato_interno: "Contato marcado como interno ou da equipe",
  teto_do_visitante_anonimo: "Limite de mensagens para visitante sem cadastro atingido",
  fora_da_lista_de_teste: "Número do canal em modo de teste e contato fora da lista de teste",
  sem_autorizacao: "Contato sem autorização para receber mensagens de acompanhamento",
  autorizacao_expirada: "Autorização do contato para mensagens expirou",
  pessoa_no_comando: "Conversa assumida por um atendente humano",
  manual: "Encerrado manualmente pela equipe",
  max_steps: "Limite máximo de etapas do fluxo atingido",
} as const;

export type CodigoMotivoDeEncerramento = keyof typeof MOTIVOS_DE_ENCERRAMENTO;

/** Devolve a frase legível para um código conhecido, ou o próprio motivo gravado. */
export function rotuloDoMotivoDeEncerramento(motivo: string): string {
  return Object.hasOwn(MOTIVOS_DE_ENCERRAMENTO, motivo)
    ? MOTIVOS_DE_ENCERRAMENTO[motivo as CodigoMotivoDeEncerramento]
    : motivo;
}
