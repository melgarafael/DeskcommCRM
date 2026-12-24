import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";
import { NuvemshopApiClient } from "@/lib/nuvemshop/api-client";
import { decryptWebhookSecret } from "@/lib/webhooks/secrets";

/**
 * O inventário e o desligamento dos webhooks que a conexão da loja registrou.
 * Servem à exclusão da organização (`lib/tenants/exclusao.ts`) e à desconexão
 * pela tela (`app/actions/integrations/disconnectNuvemshop.ts`): nos dois
 * lugares o token só serve enquanto existe — quem o apaga tenta antes remover
 * os webhooks que ficariam órfãos na Nuvemshop.
 */

export interface LojaInventariada {
  storeId: string;
  /** Decifrado antes da transação; `null` quando a credencial não abriu. */
  accessToken: string | null;
  webhookIds: number[];
}

export type DesfechoDaLoja = "ok" | "falhou" | "nao_se_aplica";

function mensagemDe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Lê a conexão da loja e decifra o token; `null` quando não há o que usar. */
export async function inventariarNuvemshop(
  admin: SupabaseClient,
  orgId: string,
): Promise<LojaInventariada | null> {
  const { data } = await admin
    .from("tenant_integrations")
    .select("oauth_access_token_encrypted, store_metadata, webhook_subscriptions")
    .eq("organization_id", orgId)
    .eq("provider", "nuvemshop")
    .maybeSingle();
  const linha = data as {
    oauth_access_token_encrypted: string | null;
    store_metadata: { store_id?: string | number } | null;
    webhook_subscriptions: Record<string, { id: number | null }> | null;
  } | null;
  // A coluna é NOT NULL: depois do `store/redact` ela guarda o bytea vazio,
  // que o supabase-js devolve como a string `"\x"` — verdadeira, mas não é
  // um token. Tratá-la como ausência (#7070).
  const credencial = linha?.oauth_access_token_encrypted;
  if (!credencial || credencial === "\\x" || !linha.store_metadata?.store_id) return null;
  let accessToken: string | null = null;
  try {
    accessToken = await decryptWebhookSecret(admin, credencial);
  } catch (err) {
    logger.warn("[nuvemshop] credencial da loja ilegível", {
      organization_id: orgId,
      erro: mensagemDe(err),
    });
  }
  const webhookIds = Object.values(linha.webhook_subscriptions ?? {})
    .map((a) => a?.id)
    .filter((id): id is number => typeof id === "number");
  return { storeId: String(linha.store_metadata.store_id), accessToken, webhookIds };
}

/** Remove os webhooks inventariados na loja; best-effort, um a um. */
export async function desligarNuvemshop(
  orgId: string,
  loja: LojaInventariada | null,
): Promise<DesfechoDaLoja> {
  if (!loja) return "nao_se_aplica";
  if (!loja.accessToken) return "falhou";
  const client = new NuvemshopApiClient({ storeId: loja.storeId, accessToken: loja.accessToken });
  let falhou = false;
  for (const id of loja.webhookIds) {
    try {
      await client.deleteWebhook(id);
    } catch (err) {
      falhou = true;
      logger.warn("[nuvemshop] falha ao remover um webhook da loja", {
        organization_id: orgId,
        erro: mensagemDe(err),
      });
    }
  }
  return falhou ? "falhou" : "ok";
}
