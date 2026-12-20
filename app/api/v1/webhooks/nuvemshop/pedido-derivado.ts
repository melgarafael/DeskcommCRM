/**
 * Pedido LGPD derivado para a organização que TINHA a loja e ainda guarda
 * pedidos do titular (issue #6680).
 *
 * O aviso `customers/redact` / `customers/data_request` resolve a organização
 * pelo número da loja, que hoje está numa só (`tenant_integrations`). Quando a
 * loja foi reconectada em outra organização (#6676), a anterior perdeu o
 * número e as credenciais, mas pode ainda guardar pedidos daquele cliente.
 *
 * Aqui o pedido NÃO é copiado: para cada organização que já teve a loja
 * (`nuvemshop.store_released_to_other_org` na auditoria) e tem pedido com
 * `customer_external_id` igual ao id do cliente na loja, nasce um pedido LGPD
 * próprio, com payload mínimo — só o id do cliente na loja e o id do pedido de
 * origem. Nunca e-mail, telefone ou documento: a organização sem pegada não
 * recebe nada, e a que tem recebe só o ponteiro que o worker dela resolve pelo
 * id, como já faz (`findContactByExternalId`).
 *
 * Cada pedido derivado tem o PRÓPRIO ponteiro em `webhook_events_log`
 * (organização antiga + chave externa com sufixo `:derivado`): a reentrega do
 * mesmo aviso não duplica o pedido, mesmo que o ponteiro da organização atual
 * tenha sido reaberto por erro ou por estar fora da janela de reentrega.
 *
 * Este arquivo prepara os alvos e abre o ponteiro de cada um; a gravação do
 * pedido (`createLgpdRequest`), o sinal e a auditoria ficam nas duas rotas de
 * webhook — os únicos chamadores que o gate `so-a-nuvemshop-cria-pedido-de-
 * titular` admite.
 */

import type { createAdminClient } from "@/lib/supabase/admin";
import {
  organizacaoGuardaPedidoDoCliente,
  organizacoesQueTiveramALoja,
} from "@/lib/nuvemshop/loja-em-varias-empresas";
import {
  abrirCicloLgpd,
  gravarPonteiroLgpd,
  type LinhaDoPonteiro,
} from "./ponteiro-lgpd";

type Admin = ReturnType<typeof createAdminClient>;

export interface PedidoDerivadoInput {
  admin: Admin;
  /** Organização que tem a loja hoje — já recebeu o pedido de origem. */
  orgAtual: string;
  storeId: string;
  /** Id do cliente na loja (`customer.id`); sem ele não há pegada a procurar. */
  customerId: string | null;
  eventType: "customer/redact" | "customer/data_request";
  /** Chave externa do aviso de origem, a mesma do ponteiro da organização atual. */
  externalEventId: string;
  /** Id do pedido LGPD criado na organização que tem a loja hoje. */
  origemRequestId: string;
}

/** Um pedido derivado pronto para nascer: destino, payload mínimo e ponteiro. */
export interface PedidoDerivadoAlvo {
  organizationId: string;
  payload: Record<string, unknown>;
  webhookLogId: string | null;
}

/** O payload do pedido derivado: só ids, nenhum dado pessoal. */
export function payloadDerivado(
  customerId: string,
  origemRequestId: string,
): Record<string, unknown> {
  return {
    customer: { id: customerId },
    pedido_origem_id: origemRequestId,
  };
}

/**
 * Prepara os pedidos derivados às organizações anteriores com pegada local e
 * abre o ponteiro próprio de cada uma. Organização sem o pedido do cliente não
 * entra na lista; ponteiro já `processed` na janela também não.
 */
export async function abrirPedidosDerivados(
  input: PedidoDerivadoInput,
): Promise<PedidoDerivadoAlvo[]> {
  const { admin, orgAtual, storeId, customerId, eventType, externalEventId, origemRequestId } =
    input;

  if (!customerId) return [];

  const origens = await organizacoesQueTiveramALoja(admin, storeId, orgAtual);
  const alvos: PedidoDerivadoAlvo[] = [];

  for (const org of origens) {
    if (!(await organizacaoGuardaPedidoDoCliente(admin, org, customerId))) continue;

    const payload = payloadDerivado(customerId, origemRequestId);
    const linha: LinhaDoPonteiro = {
      organization_id: org,
      provider: "nuvemshop",
      http_method: "POST",
      // Nada do aviso original é copiado (headers e corpo trazem o titular):
      // o ponteiro derivado guarda só os ids que já existem no payload mínimo.
      headers: {},
      raw_body: JSON.stringify(payload),
      payload_parsed: payload,
      signature_header: null,
      valid_signature: true,
      event_type: eventType,
      external_id: `${externalEventId}:derivado`,
      status: "received",
      attempts: 0,
    };

    const ciclo = await abrirCicloLgpd(admin, linha, await gravarPonteiroLgpd(admin, linha));
    if (ciclo.tipo !== "ciclo") continue;

    alvos.push({ organizationId: org, payload, webhookLogId: ciclo.id });
  }

  return alvos;
}
