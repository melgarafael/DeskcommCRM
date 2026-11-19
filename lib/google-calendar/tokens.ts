/**
 * Token lifecycle for the Google Calendar integration — shared by REST
 * handlers, MCP tools and the periodic sync worker.
 *
 * Reuses `fn_encrypt_oauth`/`fn_decrypt_oauth` (pgcrypto, keyed by the
 * `app.nuvemshop_oauth_key` GUC — generic name, not Nuvemshop-specific; both
 * providers share the same encryption key) already used by the Nuvemshop
 * integration, so no new DB key/GUC was needed for this provider.
 */

import type { SupabaseClient } from "@supabase/supabase-js";

import { getConfig } from "./config";
import { refreshAccessToken } from "./oauth";

// Refresh proactively — Google access tokens live ~1h; refresh once fewer
// than 5 min remain to avoid a race against an in-flight API call.
const REFRESH_MARGIN_MS = 5 * 60 * 1000;

interface TenantIntegrationRow {
  id: string;
  oauth_access_token_encrypted: string;
  oauth_refresh_token_encrypted: string | null;
  expires_at: string | null;
  status: string;
}

export type ValidTokenResult =
  | { ok: true; accessToken: string }
  | { ok: false; reason: "not_connected" | "not_configured" | "refresh_failed" };

export async function getValidAccessToken(
  admin: SupabaseClient,
  organizationId: string,
): Promise<ValidTokenResult> {
  const cfg = getConfig();
  if (!cfg) return { ok: false, reason: "not_configured" };

  const { data: integration } = await admin
    .from("tenant_integrations")
    .select("id, oauth_access_token_encrypted, oauth_refresh_token_encrypted, expires_at, status")
    .eq("organization_id", organizationId)
    .eq("provider", "google_calendar")
    .maybeSingle<TenantIntegrationRow>();

  if (!integration || integration.status === "disconnected") {
    return { ok: false, reason: "not_connected" };
  }

  const expiresAt = integration.expires_at ? new Date(integration.expires_at).getTime() : 0;
  const needsRefresh = !expiresAt || expiresAt - Date.now() < REFRESH_MARGIN_MS;

  if (!needsRefresh) {
    const { data: decrypted } = await admin.rpc("fn_decrypt_oauth", {
      ciphertext: integration.oauth_access_token_encrypted,
    });
    if (decrypted) return { ok: true, accessToken: decrypted as string };
  }

  if (!integration.oauth_refresh_token_encrypted) {
    return { ok: false, reason: "refresh_failed" };
  }

  const { data: refreshToken } = await admin.rpc("fn_decrypt_oauth", {
    ciphertext: integration.oauth_refresh_token_encrypted,
  });
  if (!refreshToken) return { ok: false, reason: "refresh_failed" };

  const result = await refreshAccessToken(refreshToken as string, cfg);
  if (!result.ok) {
    await admin
      .from("tenant_integrations")
      .update({ status: "token_expired", status_reason: result.error })
      .eq("id", integration.id);
    return { ok: false, reason: "refresh_failed" };
  }

  const { data: newEncryptedAccess } = await admin.rpc("fn_encrypt_oauth", {
    plaintext: result.accessToken,
  });

  await admin
    .from("tenant_integrations")
    .update({
      oauth_access_token_encrypted: newEncryptedAccess,
      expires_at: new Date(Date.now() + result.expiresInSec * 1000).toISOString(),
      status: "healthy",
      status_reason: null,
      last_health_check_at: new Date().toISOString(),
    })
    .eq("id", integration.id);

  return { ok: true, accessToken: result.accessToken };
}
