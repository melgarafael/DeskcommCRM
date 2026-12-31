import { OPERACOES, type ChaveDeOperacao } from "../contratos";
import { agenteAlterar, agenteCriar, agenteReverter } from "./agente";
import { OPERACOES_DO_CRM } from "./crm";
import { memoriaAnotar } from "./memoria";
import type { Operacao } from "./tipos";

const REGISTRO = {
  ...OPERACOES_DO_CRM,
  "agente.criar": agenteCriar,
  "agente.alterar": agenteAlterar,
  "agente.reverter": agenteReverter,
  "memoria.anotar": memoriaAnotar,
} as const satisfies Record<ChaveDeOperacao, unknown>;

/** Toda operação que um trabalhador pode propor. Fora daqui não há mudança possível. */
export function operacaoDe(chave: string): Operacao | null {
  if (!(OPERACOES as readonly string[]).includes(chave)) return null;
  return REGISTRO[chave as ChaveDeOperacao] as unknown as Operacao;
}
