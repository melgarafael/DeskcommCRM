/**
 * Google Calendar integration — static configuration + env-derived credentials.
 *
 * Env vars `GOOGLE_CALENDAR_CLIENT_ID`, `GOOGLE_CALENDAR_CLIENT_SECRET` are
 * intentionally optional at build time. `getConfig()` returns null when either
 * is missing — callers must surface a `not_configured` error and the UI shows
 * a "configure env" card, same pattern as `lib/nuvemshop/config.ts`.
 *
 * Modelo do produto: UM calendário por organização (o calendário `primary` da
 * conta Google conectada), replicado localmente na tabela `appointments`.
 */

export const GOOGLE_OAUTH_BASE = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_CALENDAR_API_BASE = "https://www.googleapis.com/calendar/v3";
export const APP_USER_AGENT = "DeskcommCRM (rafael@maudibrasil.com.br)";

// Escopo único cobre leitura/escrita de eventos + metadados do calendário
// (timezone, nome). Sem `calendar.readonly`/`calendar.events`-only porque o
// sync periódico também precisa ler `calendars.get` para timezone.
export const GOOGLE_CALENDAR_SCOPE = "https://www.googleapis.com/auth/calendar";

// Calendário único por organização: sempre o "primary" da conta conectada.
export const PRIMARY_CALENDAR_ID = "primary";

export interface GoogleCalendarConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export function getConfig(): GoogleCalendarConfig | null {
  const clientId = process.env.GOOGLE_CALENDAR_CLIENT_ID || "";
  const clientSecret = process.env.GOOGLE_CALENDAR_CLIENT_SECRET || "";
  const appUrl = process.env.NEXT_PUBLIC_APP_URL || "";
  if (!clientId || !clientSecret || !appUrl) return null;
  return {
    clientId,
    clientSecret,
    redirectUri: `${appUrl}/api/v1/integrations/google-calendar/callback`,
  };
}

export function isConfigured(): boolean {
  return getConfig() !== null;
}
