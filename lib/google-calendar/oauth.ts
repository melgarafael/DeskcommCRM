/**
 * Google OAuth 2.0 helpers for the Calendar integration.
 *
 * Endpoints per Google Identity docs:
 *  - Authorize: https://accounts.google.com/o/oauth2/v2/auth
 *  - Token:     https://oauth2.googleapis.com/token
 *
 * `access_type=offline` + `prompt=consent` are required to guarantee a
 * `refresh_token` on every connect (Google only issues it on first consent
 * unless `prompt=consent` forces re-consent) — access tokens expire in ~1h and
 * the periodic sync worker needs to refresh unattended.
 */

import { APP_USER_AGENT, GOOGLE_CALENDAR_SCOPE, GOOGLE_OAUTH_BASE, GOOGLE_TOKEN_URL, type GoogleCalendarConfig } from "./config";

export interface AuthorizeUrlInput {
  clientId: string;
  redirectUri: string;
  state: string;
}

export function buildAuthorizeUrl({ clientId, redirectUri, state }: AuthorizeUrlInput): string {
  const url = new URL(GOOGLE_OAUTH_BASE);
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", GOOGLE_CALENDAR_SCOPE);
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("include_granted_scopes", "true");
  url.searchParams.set("state", state);
  return url.toString();
}

export interface TokenSuccess {
  ok: true;
  accessToken: string;
  refreshToken: string | null;
  scope: string;
  expiresInSec: number;
}

export interface TokenFailure {
  ok: false;
  error: string;
  status?: number;
  raw?: string;
}

export type TokenResult = TokenSuccess | TokenFailure;

interface RawTokenResponse {
  access_token?: string;
  refresh_token?: string;
  token_type?: string;
  scope?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
}

async function postToken(params: Record<string, string>): Promise<TokenResult> {
  let res: Response;
  try {
    res = await fetch(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": APP_USER_AGENT,
      },
      body: new URLSearchParams(params).toString(),
      cache: "no-store",
    });
  } catch (err) {
    return { ok: false, error: "network_error", raw: (err as Error).message };
  }

  const text = await res.text();
  let parsed: RawTokenResponse;
  try {
    parsed = JSON.parse(text) as RawTokenResponse;
  } catch {
    return { ok: false, error: "invalid_token_response", raw: text };
  }

  if (!res.ok || !parsed.access_token) {
    return {
      ok: false,
      error: parsed.error ?? "token_exchange_failed",
      status: res.status,
      raw: parsed.error_description ?? text,
    };
  }

  return {
    ok: true,
    accessToken: parsed.access_token,
    refreshToken: parsed.refresh_token ?? null,
    scope: parsed.scope ?? "",
    expiresInSec: parsed.expires_in ?? 3600,
  };
}

export function exchangeCodeForToken(code: string, cfg: GoogleCalendarConfig): Promise<TokenResult> {
  return postToken({
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    grant_type: "authorization_code",
    code,
    redirect_uri: cfg.redirectUri,
  });
}

/**
 * Refresh flow never returns a new `refresh_token` (Google keeps the original
 * valid indefinitely unless revoked) — callers must preserve the one stored
 * at connect time.
 */
export function refreshAccessToken(refreshToken: string, cfg: GoogleCalendarConfig): Promise<TokenResult> {
  return postToken({
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    grant_type: "refresh_token",
    refresh_token: refreshToken,
  });
}
