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
 * próprio, com payload mínimo — só o id do cliente na loja. Nunca e-mail,
 * telefone ou documento, e nunca o id do pedido da organização de origem: a
 * correlação fica só na auditoria da plataforma. A organização sem pegada não recebe nada.
 *
 * O derivado nasce `received` e NÃO executa sozinho: nenhum sinal ao worker na
 * criação. Uma pessoa da organização de destino aprova
 * (`/api/v1/lgpd/requests/[id]/approve`, que emite o sinal) ou recusa
 * (`/refuse`). A lista de organizações anteriores não é prova de que a
 * organização teve a loja (limite declarado em `organizacoesQueTiveramALoja`).
 *
 * Cada pedido derivado tem o PRÓPRIO ponteiro em `webhook_events_log`
 * (organização antiga + chave externa com sufixo `:derivado`): a reentrega do
 * mesmo aviso não duplica o pedido, mesmo que o ponteiro da organização atual
 * tenha sido reaberto por erro ou por estar fora da janela de reentrega.
 *
 * Este arquivo prepara os alvos, abre o ponteiro de cada um e registra a falha;
 * a gravação do pedido (`createLgpdRequest`) e a auditoria do nascimento ficam
 * nas duas rotas de webhook — os únicos chamadores que o gate
 * `so-a-nuvemshop-cria-pedido-de-titular` admite.
 */

import { audit } from "@/lib/audit";
import { logger } from "@/lib/logger";
import type { createAdminClient } from "@/lib/supabase/admin";
import {
  organizacoesQueTiveramALoja,
  pegadaDoClienteNaOrganizacao,
} from "@/lib/nuvemshop/loja-em-varias-empresas";
import {
  abrirCicloLgpd,
  fecharPonteiroLgpd,
  gravarPonteiroLgpd,
  type LinhaDoPonteiro,
} from "./ponteiro-lgpd";

type Admin = ReturnType<typeof createAdminClient>;

type EventoDerivado = "customer/redact" | "customer/data_request";

export interface PedidoDerivadoInput {
  admin: Admin;
  /** Organização que tem a loja hoje — já recebeu o pedido de origem. */
  orgAtual: string;
  storeId: string;
  /** Id do cliente na loja (`customer.id`); sem ele não há pegada a procurar. */
  customerId: string | null;
  eventType: EventoDerivado;
  /** Chave externa do aviso de origem, a mesma do ponteiro da organização atual. */
  externalEventId: string;
}

/** Um pedido derivado pronto para nascer: destino, contato local, payload mínimo e ponteiro. */
export interface PedidoDerivadoAlvo {
  organizationId: string;
  /** O contato que os pedidos da PRÓPRIA organização de destino apontam, se for um só. */
  contactId: string | null;
  payload: Record<string, unknown>;
  webhookLogId: string | null;
}

/** O payload do pedido derivado: só o id do cliente na loja, nenhum dado pessoal. */
export function payloadDerivado(customerId: string): Record<string, unknown> {
  return { customer: { id: customerId } };
}

/**
 * Prepara os pedidos derivados às organizações anteriores com pegada local e
 * abre o ponteiro próprio de cada uma. Organização sem o pedido do cliente não
 * entra na lista; ponteiro já `processed` na janela também não.
 */
export async function abrirPedidosDerivados(
  input: PedidoDerivadoInput,
): Promise<PedidoDerivadoAlvo[]> {
  const { admin, orgAtual, storeId, customerId, eventType, externalEventId } = input;

  if (!customerId) return [];

  const origens = await organizacoesQueTiveramALoja(admin, storeId, orgAtual);
  const alvos: PedidoDerivadoAlvo[] = [];

  for (const org of origens) {
    const pegada = await pegadaDoClienteNaOrganizacao(admin, org, customerId);
    if (!pegada) continue;

    const payload = payloadDerivado(customerId);
    const linha: LinhaDoPonteiro = {
      organization_id: org,
      provider: "nuvemshop",
      http_method: "POST",
      // Nada do aviso original é copiado (headers e corpo trazem o titular):
      // o ponteiro derivado guarda só o payload mínimo.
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

    alvos.push({ organizationId: org, contactId: pegada.contactId, payload, webhookLogId: ciclo.id });
  }

  return alvos;
}

/**
 * O derivado não nasceu. O ponteiro principal fecha `processed` e a Nuvemshop
 * não reentrega: sem rastro, o pedido perdido não volta nunca. Fica o erro no
 * logger, a auditoria na organização de destino e o ponteiro derivado `error`.
 */
export async function registrarFalhaDoDerivado(
  admin: Admin,
  alvo: PedidoDerivadoAlvo,
  contexto: { storeId: string; customerId: string | null; eventType: EventoDerivado; erro: unknown },
): Promise<void> {
  const mensagem = contexto.erro instanceof Error ? contexto.erro.message : String(contexto.erro);
  logger.error("[lgpd-pedido-derivado] createLgpdRequest failed", {
    organization_id: alvo.organizationId,
    event_type: contexto.eventType,
    webhook_log_id: alvo.webhookLogId,
    error: mensagem,
  });
  await audit({
    action: "lgpd.derived_request_failed",
    organizationId: alvo.organizationId,
    resourceType: "webhook_events_log",
    resourceId: alvo.webhookLogId,
    metadata: {
      source: "nuvemshop",
      store_id: contexto.storeId,
      external_customer_id: contexto.customerId,
      event_type: contexto.eventType,
      motivo: "lgpd_request_create_failed",
    },
  });
  if (alvo.webhookLogId) {
    await fecharPonteiroLgpd(admin, alvo.organizationId, alvo.webhookLogId, {
      ok: false,
      motivo: "lgpd_request_create_failed",
    });
  }
}
