/**
 * Os ITENS DO NEGÓCIO para o envelope do webhook de saída — #5726.
 *
 * ─── Por que existe um módulo só para isto ──────────────────────────────────
 *
 * O evento `lead.won` já sai pelo webhook de saída (`call-webhook.ts`) com o
 * negócio, o contato e o payload do barramento `{ lead_id, value_cents }`.
 * Quem monta um serviço local de impressão precisa do PEDIDO — os itens do que
 * foi vendido —, e eles não moram no `crm_leads`: moram em `sale_items`, da
 * comanda (venda) ligada ao negócio por `crm_lead_links`
 * (`target_kind = 'order'`, `link_kind = 'comanda_no_ganho'`), o mesmo vínculo
 * que `lib/financeiro/comanda-do-ganho.ts` grava no ganho.
 *
 * ─── O que NUNCA sai ────────────────────────────────────────────────────────
 *
 * A projeção é uma LISTA FECHADA de campos (`CAMPOS_PUBLICOS_DO_ITEM`), como a
 * do lead e a do contato em `call-webhook.ts`: `organization_id`, `sale_id`,
 * `attendant_user_id` (UUID interno de pessoa) e `commission_percent` ficam
 * fora. O item é o que a cozinha precisa para imprimir: nome, quantidade,
 * preço e total.
 *
 * ─── A leitura NUNCA derruba a entrega ──────────────────────────────────────
 *
 * `sale_items` é tabela do módulo financeiro (provisionada só onde o módulo
 * está instalado). Sem vínculo, sem comanda ou sem item, a função devolve
 * `undefined` e a chave `items` simplesmente não nasce no corpo — a mesma
 * régua do `attribution` e do `owner`. Erro de leitura vira `logger.warn` e a
 * entrega segue: o webhook do ganho é mais importante que o enfeite dos itens.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import {
  ALVO_DE_VINCULO_DA_COMANDA,
  VINCULO_DE_COMANDA_NO_GANHO,
} from "@/lib/financeiro/comanda-do-ganho";
import { logger } from "@/lib/logger";

/** Os campos do item que saem no envelope — lista fechada, como a do lead. */
export const CAMPOS_PUBLICOS_DO_ITEM = [
  "id",
  "description",
  "quantity",
  "unit_price_cents",
  "discount_cents",
  "total_cents",
] as const;

function itemPublico(row: unknown): Record<string, unknown> | null {
  if (!row || typeof row !== "object") return null;
  const source = row as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const chave of CAMPOS_PUBLICOS_DO_ITEM) {
    if (chave in source) out[chave] = source[chave];
  }
  return Object.keys(out).length > 0 ? out : null;
}

/**
 * Os itens da venda ligada ao negócio, na ordem em que foram lançados, ou
 * `undefined` quando não há venda ligada, não há item, ou a leitura falhou.
 */
export async function itensDoNegocio(
  admin: SupabaseClient,
  organizationId: string,
  leadId: string | null,
): Promise<Array<Record<string, unknown>> | undefined> {
  if (!leadId) return undefined;
  try {
    const { data: vinculo, error: erroVinculo } = await admin
      .from("crm_lead_links")
      .select("target_id")
      .eq("organization_id", organizationId)
      .eq("lead_id", leadId)
      .eq("target_kind", ALVO_DE_VINCULO_DA_COMANDA)
      .eq("link_kind", VINCULO_DE_COMANDA_NO_GANHO)
      .limit(1)
      .maybeSingle();
    if (erroVinculo) {
      logger.warn(
        "[itens-do-negocio] vínculo do negócio com a venda não lido: a chave items sai do corpo",
        {
          organizationId,
          leadId,
          erro: erroVinculo.message,
        },
      );
      return undefined;
    }
    const saleId = (vinculo as { target_id?: unknown } | null)?.target_id;
    if (typeof saleId !== "string" || saleId === "") return undefined;

    const { data: linhas, error: erroItens } = await admin
      .from("sale_items")
      .select(CAMPOS_PUBLICOS_DO_ITEM.join(", "))
      .eq("organization_id", organizationId)
      .eq("sale_id", saleId)
      .order("created_at", { ascending: true });
    if (erroItens) {
      logger.warn("[itens-do-negocio] itens da venda não lidos: a chave items sai do corpo", {
        organizationId,
        leadId,
        saleId,
        erro: erroItens.message,
      });
      return undefined;
    }
    if (!Array.isArray(linhas) || linhas.length === 0) return undefined;

    const itens = linhas
      .map(itemPublico)
      .filter((item): item is Record<string, unknown> => item !== null);
    return itens.length > 0 ? itens : undefined;
  } catch (err) {
    logger.warn("[itens-do-negocio] leitura lançou: a chave items sai do corpo", {
      organizationId,
      leadId,
      erro: err instanceof Error ? err.message : String(err),
    });
    return undefined;
  }
}
