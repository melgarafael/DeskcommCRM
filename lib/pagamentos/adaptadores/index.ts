/**
 * O REGISTRO de gateways do recebimento do cliente final: o vocabulário de
 * `organization_payment_gateways.provider` mora aqui (o banco confere só a
 * forma). Gateway novo: um arquivo nesta pasta, uma linha aqui e um teste.
 */
import { adaptadorAsaas } from "./asaas";
import { adaptadorPagarme } from "./pagarme";
import type { AdaptadorDeRecebimento } from "./porta";

export const ADAPTADORES_DE_RECEBIMENTO: Readonly<Record<string, AdaptadorDeRecebimento>> = Object.freeze({
  asaas: adaptadorAsaas,
  pagarme: adaptadorPagarme,
});

/** `null` se o gateway gravado na conta não existe neste servidor. */
export function adaptadorDeRecebimento(id: string): AdaptadorDeRecebimento | null {
  return Object.hasOwn(ADAPTADORES_DE_RECEBIMENTO, id) ? (ADAPTADORES_DE_RECEBIMENTO[id] ?? null) : null;
}
