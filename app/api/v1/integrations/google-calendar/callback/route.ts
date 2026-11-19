/**
 * GET /api/v1/integrations/google-calendar/callback
 *
 * OAuth callback. Valida state, troca code por tokens, criptografa,
 * faz upsert em tenant_integrations e lê metadados do calendário `primary`
 * (timezone/nome) para exibir na UI. Não registra webhook — o sync é por
 * polling periódico (worker, Task 8), não push notification.
 *
 * Falhas redirecionam de volta com `?error=<code>`; toda tentativa é
 * auditada.
 */

import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { env } from "@/lib/env";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import { getConfig } from "@/lib/google-calendar/config";
import { exchangeCodeForToken } from "@/lib/google-calendar/oauth";
import { GoogleCalendarApiClient } from "@/lib/google-calendar/api-client";
import { verifyState } from "@/lib/google-calendar/state";

export const dynamic = "force-dynamic";

function redirectTo(path: string): NextResponse {
  const base = env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";
  return NextResponse.redirect(new URL(path, base));
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const stateParam = url.searchParams.get("state");
  const oauthError = url.searchParams.get("error"); // usuário negou consentimento

  const cfg = getConfig();
  if (!cfg) {
    return redirectTo(`/app/integrations/google-calendar?error=not_configured`);
  }

  const state = verifyState(stateParam);
  if (!state) {
    await audit({
      action: "google_calendar.oauth_failed",
      metadata: { reason: "invalid_state" },
    });
    return redirectTo(`/app/integrations/google-calendar?error=invalid_state`);
  }

  if (oauthError) {
    await audit({
      action: "google_calendar.oauth_failed",
      organizationId: state.orgId,
      metadata: { reason: "user_denied", detail: oauthError },
    });
    return redirectTo(`/app/integrations/google-calendar?error=user_denied`);
  }

  if (!code) {
    await audit({
      action: "google_calendar.oauth_failed",
      organizationId: state.orgId,
      metadata: { reason: "missing_code" },
    });
    return redirectTo(`/app/integrations/google-calendar?error=missing_code`);
  }

  const tokenRes = await exchangeCodeForToken(code, cfg);
  if (!tokenRes.ok) {
    await audit({
      action: "google_calendar.oauth_failed",
      organizationId: state.orgId,
      metadata: { reason: tokenRes.error, status: tokenRes.status ?? null },
    });
    return redirectTo(`/app/integrations/google-calendar?error=${tokenRes.error}`);
  }

  if (!tokenRes.refreshToken) {
    // Sem refresh_token o sync periódico morre em ~1h. Acontece quando o
    // usuário já autorizou o app antes e o Google não reemite (mesmo com
    // prompt=consent isso é raríssimo, mas falha alto e explícito é melhor
    // que degradar silenciosamente).
    await audit({
      action: "google_calendar.oauth_failed",
      organizationId: state.orgId,
      metadata: { reason: "missing_refresh_token" },
    });
    return redirectTo(`/app/integrations/google-calendar?error=missing_refresh_token`);
  }

  const { accessToken, refreshToken, scope, expiresInSec } = tokenRes;
  const admin = createAdminClient();

  const [encryptedAccess, encryptedRefresh] = await Promise.all([
    admin.rpc("fn_encrypt_oauth", { plaintext: accessToken }),
    admin.rpc("fn_encrypt_oauth", { plaintext: refreshToken }),
  ]);

  if (encryptedAccess.error || !encryptedAccess.data || encryptedRefresh.error || !encryptedRefresh.data) {
    await audit({
      action: "google_calendar.oauth_failed",
      organizationId: state.orgId,
      metadata: {
        reason: "encrypt_failed",
        error: encryptedAccess.error?.message ?? encryptedRefresh.error?.message ?? "no_data",
      },
    });
    return redirectTo(`/app/integrations/google-calendar?error=encrypt_failed`);
  }

  // Metadados do calendário (timezone, nome) — melhora a UI e informa o
  // sync worker sobre o timezone canônico da organização.
  let calendarMeta: { summary?: string; timeZone?: string } = {};
  try {
    const client = new GoogleCalendarApiClient({ accessToken });
    const meta = await client.getCalendar();
    calendarMeta = { summary: meta.summary, timeZone: meta.timeZone };
  } catch {
    // Best-effort — segue sem metadados, a integração continua utilizável.
  }

  const scopes = scope ? scope.split(/[\s,]+/).filter(Boolean) : [];

  const { error: upsertErr } = await admin.from("tenant_integrations").upsert(
    {
      organization_id: state.orgId,
      provider: "google_calendar",
      oauth_access_token_encrypted: encryptedAccess.data,
      oauth_refresh_token_encrypted: encryptedRefresh.data,
      scopes,
      status: "healthy",
      status_reason: null,
      store_metadata: calendarMeta,
      expires_at: new Date(Date.now() + expiresInSec * 1000).toISOString(),
      webhook_secret_encrypted: null,
      webhook_subscriptions: {},
      last_sync_at: new Date().toISOString(),
      last_health_check_at: new Date().toISOString(),
    },
    { onConflict: "organization_id,provider" },
  );

  if (upsertErr) {
    await audit({
      action: "google_calendar.oauth_failed",
      organizationId: state.orgId,
      metadata: { reason: "db_upsert_failed", error: upsertErr.message },
    });
    return redirectTo(`/app/integrations/google-calendar?error=db_upsert_failed`);
  }

  await audit({
    action: "google_calendar.connected",
    organizationId: state.orgId,
    resourceType: "tenant_integration",
    requestId: randomUUID(),
    metadata: { scopes, calendar_timezone: calendarMeta.timeZone ?? null },
  });

  return redirectTo(`/app/integrations/google-calendar?ok=1`);
}
