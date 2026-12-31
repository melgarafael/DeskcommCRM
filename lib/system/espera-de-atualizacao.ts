/**
 * Regra de espera da atualização automática (#5562).
 *
 * O app lê os indicadores de uso (mensagens recentes e trabalho em andamento) e
 * devolve ao agente apenas um MOTIVO agregado — nunca conteúdo de conversa. O
 * host combina esse motivo com a janela de manutenção; aqui ficam as funções
 * puras para que a decisão seja testável sem banco nem relógio global.
 */

export const MOTIVO_FORA_DA_JANELA = "fora_da_janela";
export const MOTIVO_ATIVIDADE_RECENTE = "atividade_recente";
export const MOTIVO_ATENDIMENTO_EM_ANDAMENTO = "atendimento_em_andamento";
export const MOTIVO_ATIVIDADE_INDISPONIVEL = "atividade_indisponivel";
export const MOTIVO_JANELA_PERDIDA_SEM_INICIO = "janela_perdida_sem_inicio";

/** Teto generoso: uma semana. Acima disso o valor é recusado, não vira espera infinita. */
const MINUTOS_MAXIMOS_SEM_USO = 7 * 24 * 60;

/**
 * Lê `SYSTEM_UPDATE_IDLE_MINUTES`. Vazio, zero, não numérico ou absurdo = sem
 * regra de inatividade (o comportamento anterior à #5562 continua).
 */
export function minutosSemUso(valor: string | undefined | null): number | null {
  const texto = (valor ?? "").trim();
  if (!texto) return null;
  if (!/^\d+$/.test(texto)) return null;
  const minutos = Number(texto);
  if (!Number.isSafeInteger(minutos) || minutos <= 0 || minutos > MINUTOS_MAXIMOS_SEM_USO) {
    return null;
  }
  return minutos;
}

export interface IndicadoresDeUso {
  /** ISO do último envio/recebimento real (mensagens e ações humanas). */
  ultimaAtividadeEm: string | null;
  /** Há envio pendente na fila (`queued`/`sending`). */
  envioEmAndamento: boolean;
  /** Há turno de IA em andamento (run aberto em `ai_agent_runs`). */
  iaEmAndamento: boolean;
}

/**
 * Motivo para NÃO iniciar a atualização agora, ou `null` quando a instalação
 * está ociosa o bastante. `indicadores === null` significa que o app não
 * conseguiu medir — nesse caso adia (nunca libera no escuro).
 */
export function motivoDeEsperaPorUso(
  agora: Date,
  minutos: number | null,
  indicadores: IndicadoresDeUso | null,
): string | null {
  if (!minutos || minutos <= 0) return null;
  if (!indicadores) return MOTIVO_ATIVIDADE_INDISPONIVEL;
  if (indicadores.envioEmAndamento || indicadores.iaEmAndamento) {
    return MOTIVO_ATENDIMENTO_EM_ANDAMENTO;
  }
  if (indicadores.ultimaAtividadeEm) {
    const ultima = Date.parse(indicadores.ultimaAtividadeEm);
    if (
      Number.isFinite(ultima) &&
      agora.getTime() - ultima < minutos * 60 * 1000
    ) {
      return MOTIVO_ATIVIDADE_RECENTE;
    }
  }
  return null;
}

/** Tradução humana do motivo — usada na resposta ao segundo clique e no aviso. */
export function textoDoMotivoDeEspera(motivo: string): string {
  switch (motivo) {
    case MOTIVO_FORA_DA_JANELA:
      return "fora da janela de manutenção";
    case MOTIVO_ATIVIDADE_RECENTE:
      return "houve atividade recente no CRM";
    case MOTIVO_ATENDIMENTO_EM_ANDAMENTO:
      return "havia atendimento em andamento";
    case MOTIVO_ATIVIDADE_INDISPONIVEL:
      return "não foi possível medir a atividade do CRM";
    case MOTIVO_JANELA_PERDIDA_SEM_INICIO:
      return "a janela terminou sem o agente iniciar o pedido";
    default:
      return motivo || "motivo não informado";
  }
}
