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
 */

import type { createAdminClient } from "@/lib/supabase/admin";
import { audit } from "@/lib/audit";
import { createLgpdRequest } from "@/lib/lgpd/repository";
import {
  organizacaoGuardaPedidoDoCliente,
  organizacoesQueTiveramALoja,
} from "@/lib/nuvemshop/loja-em-varias-empresas";
import {
  abrirCicloLgpd,
  fecharPonteiroLgpd,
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
  requestType: "redact" | "data_request";
  /** Chave externa do aviso de origem, a mesma do ponteiro da organização atual. */
  externalEventId: string;
  /** Id do pedido LGPD criado na organização que tem a loja hoje. */
  origemRequestId: string;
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
 * Entrega o pedido derivado às organizações anteriores com pegada local.
 * Devolve os ids dos pedidos criados nesta chamada. Falha ao criar um derivado
 * é registrada e fecha o ponteiro dele como `error`: o pedido principal, que
 * já nasceu, não deixa de ser respondido por causa da entrega secundária.
 */
export async function entregarPedidoDerivadoASOrigens(
  input: PedidoDerivadoInput,
): Promise<string[]> {
  const {
    admin,
    orgAtual,
    storeId,
    customerId,
    eventType,
    requestType,
    externalEventId,
    origemRequestId,
  } = input;

  if (!customerId) return [];

  const origens = await organizacoesQueTiveramALoja(admin, storeId, orgAtual);
  const criados: string[] = [];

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

    const webhookLogId = ciclo.id;
    try {
      const result = await createLgpdRequest({
        organizationId: org,
        requestType,
        source: "nuvemshop",
        // O worker resolve a ficha pelo id externo, como já faz no fluxo normal.
        contactId: null,
        externalCustomerId: customerId,
        receivedAt: new Date(),
        slaDays: requestType === "redact" ? 15 : 7,
        payload,
      });
      criados.push(result.id);

      if (requestType === "redact") {
        const { error: emitErr } = await admin.rpc("emit_event", {
          p_event_type: "lgpd.redact_received",
          p_entity_kind: "lgpd_request",
          p_entity_id: result.id,
          p_payload: {
            request_id: result.id,
            organization_id: org,
            scope: "contact",
            emergency: false,
            external_customer_id: customerId,
            contact_id: null,
            pedido_origem_id: origemRequestId,
          } as unknown as Record<string, unknown>,
          p_metadata: { store_id: storeId, due_at: result.due_at },
          p_organization_id: org,
        });
        if (emitErr) {
          console.error(`[lgpd-pedido-derivado] emit_event failed: ${emitErr.message}`);
        }
      }

      await audit({
        action: requestType === "redact" ? "lgpd.redact_received" : "lgpd.data_request_received",
        organizationId: org,
        resourceType: "lgpd_request",
        resourceId: result.id,
        metadata: {
          source: "nuvemshop",
          store_id: storeId,
          external_customer_id: customerId,
          contact_id: null,
          due_at: result.due_at,
          pedido_origem_id: origemRequestId,
          webhook_log_id: webhookLogId,
          derivado: true,
        },
      });

      if (webhookLogId) {
        await fecharPonteiroLgpd(admin, org, webhookLogId, { ok: true });
      }
    } catch (err) {
      console.error(
        `[lgpd-pedido-derivado] createLgpdRequest failed for org=${org}: ${(err as Error).message}`,
      );
      if (webhookLogId) {
        await fecharPonteiroLgpd(admin, org, webhookLogId, {
          ok: false,
          motivo: "lgpd_request_create_failed",
        });
      }
    }
  }

  return criados;
}
