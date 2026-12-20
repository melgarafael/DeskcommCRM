/**
 * A mesma loja da Nuvemshop em mais de uma organização.
 *
 * Os webhooks acham a organização pelo número da loja
 * (`store_metadata->>store_id`) com `.maybeSingle()`. Quando o número casa
 * com duas linhas, o PostgREST devolve PGRST116, e as rotas tratavam isso como
 * "loja não encontrada": 404 calado (ou 200 com `tenant_not_found`) para TODO
 * aviso da loja, o `customers/redact` inclusive.
 *
 * O callback de instalação tira o número das linhas DESCONECTADAS de outras
 * organizações (`liberarLojaDeOutrasEmpresas`). Sobra o caso das duas
 * CONECTADAS, e aqui não se escolhe uma: escolher seria decidir sozinho para
 * qual empresa vai um pedido de exclusão. A rota responde 409 e audita, e uma
 * pessoa resolve desconectando a loja numa das duas.
 */

import type { NextResponse } from "next/server";
import { fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { getConfig } from "@/lib/nuvemshop/config";
import { verifyHmac } from "@/lib/nuvemshop/oauth";
import type { createAdminClient } from "@/lib/supabase/admin";

/** O erro do `.maybeSingle()` quando o número da loja casou com mais de uma linha. */
export function lojaEmMaisDeUmaEmpresa(erro: { code?: string } | null): boolean {
  return erro?.code === "PGRST116";
}

/**
 * 409 auditado para a loja em duas organizações. A assinatura é conferida
 * antes de gravar, com o segredo do app (o mesmo que o callback cifra em toda
 * linha): sem ela, quem soubesse o número da loja encheria a auditoria.
 */
export async function recusarLojaEmMaisDeUmaEmpresa(
  rawBody: string,
  assinatura: string | null,
  storeId: string,
  evento: string,
): Promise<NextResponse> {
  const cfg = getConfig();
  if (!cfg || !verifyHmac(rawBody, assinatura, cfg.clientSecret)) {
    return fail("unauthenticated", "invalid_signature", 401);
  }
  // Sem organização: a linha não pertence a nenhuma das duas, e nomear uma no
  // registro da outra vazaria quem mais usa a instalação.
  await audit({
    action: "nuvemshop.webhook_store_in_multiple_orgs",
    metadata: { store_id: storeId, event: evento },
  });
  return fail("state_conflict", "store_id_in_multiple_organizations", 409);
}

/**
 * Tira o número da loja das linhas DESCONECTADAS de outras organizações, para
 * que a loja recém-conectada em `orgId` seja a única que o webhook encontra.
 * É o que o apêndice da Loja Integrada (migration 9714) faz com as repetidas.
 *
 * O número não some: vira `store_id_anterior`, o rastro de qual organização
 * guardou dados da loja antes. Linha CONECTADA em outra organização não é
 * tocada (ver o cabeçalho). Devolve quantas linhas foram liberadas; lança no
 * erro, e quem chama decide o que fazer.
 */
export async function liberarLojaDeOutrasEmpresas(
  admin: ReturnType<typeof createAdminClient>,
  orgId: string,
  storeId: string,
): Promise<number> {
  const { data, error } = await admin
    .from("tenant_integrations")
    .select("id, organization_id, store_metadata")
    .eq("provider", "nuvemshop")
    .eq("status", "disconnected")
    .eq("store_metadata->>store_id", storeId);
  if (error) throw new Error(`lookup_failed: ${error.message}`);

  let liberadas = 0;
  for (const linha of data ?? []) {
    if (linha.organization_id === orgId) continue;
    const { store_id: _numero, ...resto } = (linha.store_metadata ?? {}) as Record<string, unknown>;
    const { data: mudou, error: erroDaEscrita } = await admin
      .from("tenant_integrations")
      .update({ store_metadata: { ...resto, store_id_anterior: storeId } })
      .eq("id", linha.id)
      .eq("organization_id", linha.organization_id)
      // Reconectada entre a leitura e a escrita: deixa como está (vira o caso
      // das duas conectadas, que o webhook recusa com 409).
      .eq("status", "disconnected")
      .eq("store_metadata->>store_id", storeId)
      .select("id");
    if (erroDaEscrita) throw new Error(`update_failed: ${erroDaEscrita.message}`);
    liberadas += (mudou ?? []).length;
  }
  return liberadas;
}
