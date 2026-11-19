/**
 * Google Calendar integration status page.
 *
 * Três estados, mesmo padrão de /app/integrations/nuvemshop:
 *   1. not_configured — env vars vazias: card "configure env".
 *   2. not_connected  — env ok, sem linha em tenant_integrations: botão Conectar.
 *   3. connected      — linha com status healthy: metadados + Desconectar.
 */

import Link from "next/link";
import { CalendarBlank } from "@/lib/ui/icons";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { loadAuthUser, resolveActiveOrg } from "@/lib/auth/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { isConfigured } from "@/lib/google-calendar/config";
import { ConnectButton, DisconnectButton } from "./_components/ConnectButton";
import { StatusToast } from "./_components/StatusToast";
import { Suspense } from "react";

interface IntegrationRow {
  id: string;
  status: string;
  scopes: string[];
  store_metadata: { summary?: string; timeZone?: string } | null;
  last_sync_at: string | null;
}

async function loadIntegration(orgId: string): Promise<IntegrationRow | null> {
  const admin = createAdminClient();
  const { data } = await admin
    .from("tenant_integrations")
    .select("id, status, scopes, store_metadata, last_sync_at")
    .eq("organization_id", orgId)
    .eq("provider", "google_calendar")
    .maybeSingle();
  return (data as IntegrationRow | null) ?? null;
}

export default async function GoogleCalendarIntegrationPage() {
  const user = await loadAuthUser();
  const activeOrg = user ? await resolveActiveOrg(user) : null;
  const configured = isConfigured();

  const integration = activeOrg && configured ? await loadIntegration(activeOrg.orgId) : null;

  const isAdmin = activeOrg?.role === "admin" || user?.is_platform_admin === true;

  return (
    <div className="mx-auto max-w-3xl space-y-6 p-6">
      <Suspense fallback={null}>
        <StatusToast />
      </Suspense>

      <header className="flex items-start gap-4">
        <div className="rounded-md border border-border bg-surface p-3">
          <CalendarBlank size={28} weight="duotone" className="text-muted-foreground" />
        </div>
        <div>
          <h1 className="text-xl font-semibold">Google Calendar</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Um calendário único para toda a organização — o agente de WhatsApp e a equipe
            agendam no mesmo lugar.
          </p>
        </div>
      </header>

      {!configured ? (
        <Card>
          <CardHeader>
            <CardTitle>Integração não configurada</CardTitle>
            <CardDescription>
              Configure <code className="rounded bg-muted px-1 py-0.5 text-xs">GOOGLE_CALENDAR_CLIENT_ID</code>{" "}
              e <code className="rounded bg-muted px-1 py-0.5 text-xs">GOOGLE_CALENDAR_CLIENT_SECRET</code> em{" "}
              <code className="rounded bg-muted px-1 py-0.5 text-xs">.env.local</code> para ativar a
              integração.
            </CardDescription>
          </CardHeader>
          <CardContent className="text-sm text-muted-foreground">
            Crie as credenciais OAuth em{" "}
            <a
              className="underline"
              href="https://console.cloud.google.com/apis/credentials"
              target="_blank"
              rel="noreferrer"
            >
              console.cloud.google.com/apis/credentials
            </a>{" "}
            com a API Google Calendar habilitada.
          </CardContent>
        </Card>
      ) : !integration || integration.status === "disconnected" ? (
        <Card>
          <CardHeader>
            <CardTitle>Conectar Google Calendar</CardTitle>
            <CardDescription>
              Você será redirecionado para autorizar o app na sua conta Google. O calendário{" "}
              <strong>primary</strong> dessa conta vira o calendário oficial da organização.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <ConnectButton disabled={!isAdmin} />
            {!isAdmin ? (
              <p className="text-xs text-muted-foreground">
                Somente administradores podem conectar integrações.
              </p>
            ) : null}
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardHeader className="flex flex-row items-start justify-between gap-3">
            <div>
              <CardTitle className="flex items-center gap-2">
                Conectado
                <Badge variant="secondary">{integration.status}</Badge>
              </CardTitle>
              <CardDescription>
                {integration.store_metadata?.summary ?? "Calendário primary"} ·{" "}
                {integration.store_metadata?.timeZone ?? "—"} · última sync:{" "}
                {integration.last_sync_at
                  ? new Date(integration.last_sync_at).toLocaleString("pt-BR")
                  : "—"}
              </CardDescription>
            </div>
            {isAdmin ? <DisconnectButton /> : null}
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <div>
              <span className="font-medium">Escopos:</span>{" "}
              {integration.scopes.length > 0 ? (
                <span className="text-muted-foreground">{integration.scopes.join(", ")}</span>
              ) : (
                <span className="text-muted-foreground">—</span>
              )}
            </div>
            <div>
              <Link href="/app/agendamentos" className="text-sm underline">
                Ver agendamentos →
              </Link>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
