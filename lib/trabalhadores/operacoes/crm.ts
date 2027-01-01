import type { ChaveDeOperacao } from "../contratos";
import { agendaJornada, agendaTipo } from "./agenda";
import { funilCriar, funilEtapas } from "./funil";
import { operacaoMontar } from "./montar";
import { negociosInscrever, negociosMover, negociosTarefa } from "./negocios";
import { retornoFluxo, retornoReverter } from "./retorno";
import type { Operacao } from "./tipos";

/** As operações que mexem em funil, agenda, retornos e negócios. O registro completo junta com as de agente e memória. */
export const OPERACOES_DO_CRM = {
  "operacao.montar": operacaoMontar,
  "funil.criar": funilCriar,
  "funil.etapas": funilEtapas,
  "agenda.tipo": agendaTipo,
  "agenda.jornada": agendaJornada,
  "retorno.fluxo": retornoFluxo,
  "retorno.reverter": retornoReverter,
  "negocios.mover": negociosMover,
  "negocios.tarefa": negociosTarefa,
  "negocios.inscrever": negociosInscrever,
} as const satisfies Partial<Record<ChaveDeOperacao, Operacao>>;

export {
  agendaJornada,
  agendaTipo,
  funilCriar,
  funilEtapas,
  negociosInscrever,
  negociosMover,
  negociosTarefa,
  operacaoMontar,
  retornoFluxo,
  retornoReverter,
};
