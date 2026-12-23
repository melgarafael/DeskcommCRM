import type { SupabaseClient } from "@supabase/supabase-js";

import { decryptWebhookSecret } from "@/lib/webhooks/secrets";

import { ARCHIVED_AT, queryTolerantToMissingArchived } from "../archived";
import { normalizarBaseUrl } from "./http";

export interface CredenciaisFzap {
  channelSessionId: string;
  baseUrl: string;
  token: string;
  instanceId: string | null;
  webhookSecret: string | null;
  webhookId: string | null;
}

/** Só as duas envs válidas habilitam o modo gerenciado; nunca é usado para operar instância. */
export function modoGerenciadoFzap(): { baseUrl: string; adminToken: string } | null {
  const baseUrl = normalizarBaseUrl(process.env.FZAP_BASE_URL ?? "");
  const adminToken = (process.env.FZAP_ADMIN_TOKEN ?? "").trim();
  if (!baseUrl || !adminToken) return null;
  return { baseUrl, adminToken };
}

export async function credenciaisDaInstanciaFzap(
  admin: SupabaseClient,
  lookup: { organizationId: string; sessionRef: string },
): Promise<CredenciaisFzap | null> {
  const { organizationId, sessionRef } = lookup;
  if (!organizationId || !sessionRef) return null;

  const porInstancia = sessionRef.startsWith("http://") || sessionRef.startsWith("https://") ? false : true;
  const base = () => {
    const q = admin
      .from("channel_sessions")
      .select(
        "id, provider, fzap_instance_id, fzap_base_url, fzap_token_encrypted, webhook_secret_encrypted, fzap_webhook_id",
      )
      .eq("organization_id", organizationId)
      .eq("provider", "fzap");
    return porInstancia ? q.eq("fzap_instance_id", sessionRef) : q.eq("fzap_base_url", sessionRef);
  };
  const { data, error } = await queryTolerantToMissingArchived(
    () => base().is(ARCHIVED_AT, null).maybeSingle(),
    () => base().maybeSingle(),
  );
  if (error) throw new Error(`fzap_creds_lookup_failed: ${error.code ?? "sem_codigo"}`);
  const linha = data as {
    id: string;
    provider: string;
    fzap_instance_id: string | null;
    fzap_base_url: string | null;
    fzap_token_encrypted: unknown;
    webhook_secret_encrypted: unknown;
    fzap_webhook_id: string | null;
  } | null;
  if (!linha || linha.provider !== "fzap" || !linha.fzap_token_encrypted || !linha.fzap_base_url) return null;
  const baseUrl = normalizarBaseUrl(linha.fzap_base_url);
  if (!baseUrl) return null;
  const token = await decryptWebhookSecret(admin, linha.fzap_token_encrypted as string);
  if (!token) return null;
  const webhookSecret = linha.webhook_secret_encrypted
    ? await decryptWebhookSecret(admin, linha.webhook_secret_encrypted as string)
    : null;
  return {
    channelSessionId: linha.id,
    baseUrl,
    token,
    instanceId: linha.fzap_instance_id,
    webhookSecret,
    webhookId: linha.fzap_webhook_id,
  };
}
