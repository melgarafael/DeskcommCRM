"use server";

/**
 * Server Action: start the Google Calendar OAuth flow for the active org.
 *
 * Mesmo padrão de `connectNuvemshop`: resolve auth + org ativa, valida env,
 * mint state HMAC, redireciona para o authorize URL do Google.
 */

import { redirect } from "next/navigation";
import { loadAuthUser, resolveActiveOrg } from "@/lib/auth/server";
import { buildAuthorizeUrl } from "@/lib/google-calendar/oauth";
import { getConfig } from "@/lib/google-calendar/config";
import { issueState } from "@/lib/google-calendar/state";

export type ConnectResult =
  | { ok: false; error: "auth_required" | "no_active_org" | "forbidden" | "not_configured" };

export async function connectGoogleCalendar(): Promise<ConnectResult> {
  const user = await loadAuthUser();
  if (!user) return { ok: false, error: "auth_required" };

  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) return { ok: false, error: "no_active_org" };

  // Só `admin` conecta integrações (RBAC) — igual Nuvemshop.
  if (activeOrg.role !== "admin" && !user.is_platform_admin) {
    return { ok: false, error: "forbidden" };
  }

  const cfg = getConfig();
  if (!cfg) return { ok: false, error: "not_configured" };

  const state = issueState(activeOrg.orgId);
  const url = buildAuthorizeUrl({ clientId: cfg.clientId, redirectUri: cfg.redirectUri, state });
  redirect(url);
}
