/**
 * As frases em português que o servidor devolve ao painel do agendamento da
 * atualização (409 e 422). O painel as mostra pelo dicionário (`t(mensagem)`):
 * cada uma precisa de tradução. Um teste percorre `MENSAGENS_DO_AGENDAMENTO` e cobra
 * `es`, `en` e `fr` de todas — frase nova entra aqui, não solta numa rota.
 *
 * Módulo PURO: sem import de servidor.
 */
import {
  MENSAGEM_IDENTIDADE_NAO_CONFIRMADA,
  MENSAGEM_JA_NA_MAIS_RECENTE,
  MENSAGEM_PERSONALIZADA,
  MENSAGEM_SEM_VERSAO_NOVA,
} from "@/lib/system/pedido-de-atualizacao";

/** 409 do clique de "Atualizar agora" e do agendamento: há run em andamento. */
export const MENSAGEM_ATUALIZACAO_EM_ANDAMENTO = "Já existe uma atualização em andamento.";

/** 422: corpo sem data válida. */
export const MENSAGEM_AGENDAMENTO_SEM_DATA = "Informe a data e a hora do agendamento.";
/** 422: menos que `ANTECEDENCIA_MINIMA_MS`. */
export const MENSAGEM_ANTECEDENCIA_MINIMA = "Agende com pelo menos 30 minutos de antecedência.";
/** 422: mais que `ANTECEDENCIA_MAXIMA_MS`. */
export const MENSAGEM_ANTECEDENCIA_MAXIMA = "Agende com no máximo 30 dias de antecedência.";

/** 409: o agendamento foi despachado ou cancelado entre a leitura e a escrita do PUT. */
export const MENSAGEM_AGENDAMENTO_MUDOU =
  "O agendamento mudou enquanto você o editava. Recarregue a página e tente de novo.";
/** 409: o DELETE chegou depois de o run nascer. */
export const MENSAGEM_AGENDAMENTO_JA_COMECOU =
  "A atualização agendada já começou e não pode mais ser cancelada.";

/** Toda frase de 409/422 que o painel do agendamento pode exibir. */
export const MENSAGENS_DO_AGENDAMENTO: readonly string[] = [
  MENSAGEM_ATUALIZACAO_EM_ANDAMENTO,
  MENSAGEM_AGENDAMENTO_SEM_DATA,
  MENSAGEM_ANTECEDENCIA_MINIMA,
  MENSAGEM_ANTECEDENCIA_MAXIMA,
  MENSAGEM_AGENDAMENTO_MUDOU,
  MENSAGEM_AGENDAMENTO_JA_COMECOU,
  // As recusas de elegibilidade que o PUT repassa no 409 (as mesmas do clique manual).
  MENSAGEM_PERSONALIZADA,
  MENSAGEM_IDENTIDADE_NAO_CONFIRMADA,
  MENSAGEM_SEM_VERSAO_NOVA,
  MENSAGEM_JA_NA_MAIS_RECENTE,
];
