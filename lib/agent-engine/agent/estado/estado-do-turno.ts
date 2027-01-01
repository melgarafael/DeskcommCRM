/**
 * Recorte 6 do #636 — as marcas que as ferramentas deixam e o resto do turno lê.
 *
 * Eram `let` soltos em `executarTurnoDoAgente`, escritos dentro de uma ferramenta e
 * lidos às vezes milhares de linhas abaixo. Aqui só mudaram de casa: quem escreve,
 * quem lê e em que ordem continua decidido no turno.
 *
 * UM OBJETO POR TURNO, PASSADO POR REFERÊNCIA. As ferramentas são montadas antes de
 * as marcas terem valor: `provide_case_update` nasce com `caseAwaitingLead` nulo e só
 * o lê quando o modelo a chama. Desestruturar ou copiar este objeto congela o valor
 * da hora da cópia. Onde o turno quer uma foto (os argumentos do `before_send`, o que
 * vai para `fim/`), ele copia o CAMPO, na hora da chamada.
 */
import type { CaseAwaitingLead } from '../human-cases';
import type { LeadStage } from '../lead-state';

export interface EstadoDoTurno {
  /**
   * Quantas vezes, neste turno, o texto do agente foi barrado por valores/negociação
   * SEM cliente esperando resposta (follow-up que falou de preço por conta própria).
   * Passa de zero → o turno não passa mais a conversa para a equipe (Spec 34).
   */
  vetosComerciaisSemPendencia: number;
  /**
   * F3-11: estágio que o MODELO confirmou via update_lead_state neste turno (a máquina
   * F2-10 é a única porta). Comparado com a sugestão do classificador no fim → divergência.
   */
  confirmedStage: LeadStage | null;
  /**
   * Lido pelo `casePromiseGate` (#1873): true só depois de `schedule_followup` AGENDAR com
   * sucesso neste turno, ou de `crm_solicitar_pagamento` deixar a cobrança com a equipe
   * (ADR-0009). Libera só a promessa de retorno, nunca a de passar a conversa.
   */
  followupAgendadoNesteTurno: boolean;
  /**
   * Spec 15: o caso desta conversa que espera uma informação do cliente, se houver. Lido
   * do banco logo antes de o modelo rodar; `provide_case_update` só aceita o id dele.
   */
  caseAwaitingLead: CaseAwaitingLead | null;
  /**
   * Spec 15: este turno abriu um caso, pelo modelo (`open_human_case`) ou por um dos
   * fail-safes (promessa sem caso, insistência clínica, turno que terminou sem mensagem).
   *
   * O banco quase sempre responde o mesmo (`hasOpenCaseForContact`), mas não quando a
   * equipe resolve o caso no meio do turno: aí só esta marca sabe que ele existiu, e é
   * ela que deixa a promessa sair e impede um segundo caso.
   */
  openedCaseThisTurn: boolean;
}

export function criarEstadoDoTurno(): EstadoDoTurno {
  return {
    vetosComerciaisSemPendencia: 0,
    confirmedStage: null,
    followupAgendadoNesteTurno: false,
    caseAwaitingLead: null,
    openedCaseThisTurn: false,
  };
}
