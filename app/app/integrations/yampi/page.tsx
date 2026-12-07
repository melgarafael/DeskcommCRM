import { Storefront } from "@/lib/ui/icons";
import Link from "next/link";
import { headers } from "next/headers";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { loadAuthUser, resolveActiveOrg } from "@/lib/auth/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { YAMPI_PROVIDER } from "@/lib/yampi/config";
import { YampiConfigForm } from "./_components/YampiConfigForm";

interface YampiIntegrationRow {
  id: string;
  status: string;
  webhook_path_token: string;
  store_metadata: { store_alias?: string } | null;
  updated_at: string | null;
}

async function loadYampiIntegration(orgId: string): Promise<YampiIntegrationRow | null> {
  const admin = createAdminClient();
  const { data } = await admin
    .from("tenant_integrations")
    .select("id, status, webhook_path_token, store_metadata, updated_at")
    .eq("organization_id", orgId)
    .eq("provider", YAMPI_PROVIDER)
    .maybeSingle();
  return (data as YampiIntegrationRow | null) ?? null;
}

export default async function YampiIntegrationPage() {
  const user = await loadAuthUser();
  const activeOrg = user ? await resolveActiveOrg(user) : null;
  const integration = activeOrg ? await loadYampiIntegration(activeOrg.orgId) : null;

  const isAdmin =
    activeOrg?.role === "admin" || (user?.is_platform_admin === true && !user.support);

  const hdrs = await headers();
  const host = hdrs.get("x-forwarded-host") ?? hdrs.get("host") ?? "";
  const proto = hdrs.get("x-forwarded-proto") ?? "https";
  const baseUrl = host ? `${proto}://${host}` : "";

  const isConnected = Boolean(integration && integration.status !== "disconnected");
  const webhookUrl =
    isConnected && integration
      ? `${baseUrl}/api/v1/webhooks/yampi/${integration.webhook_path_token}`
      : null;

  return (
    <div className="mx-auto max-w-3xl space-y-6 p-6">
      <header className="flex items-start gap-4">
        <div className="rounded-md border border-border bg-surface p-3">
          <Storefront size={28} weight="duotone" className="text-muted-foreground" />
        </div>
        <div>
          <h1 className="text-xl font-semibold">Yampi</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Conector nativo para checkout Yampi: ingere pedidos, pagamentos, recusas e carrinhos
            abandonados em tempo real para recuperar PIX pendente e avisar etapa/rastreio no
            WhatsApp via{" "}
            <Link className="underline" href="/app/webhooks">
              Automações
            </Link>
            .
          </p>
        </div>
      </header>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            Configuração do Webhook
            {integration ? (
              <Badge variant={isConnected ? "secondary" : "outline"}>{integration.status}</Badge>
            ) : null}
          </CardTitle>
          <CardDescription>
            Assinatura validada com HMAC-SHA256 via cabeçalho{" "}
            <code>X-Yampi-Hmac-SHA256</code>.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <YampiConfigForm
            isAdmin={isAdmin}
            isConnected={isConnected}
            initialAlias={integration?.store_metadata?.store_alias ?? ""}
            webhookUrl={webhookUrl}
          />
          {!isAdmin ? (
            <p className="mt-3 text-xs text-muted-foreground">
              Somente administradores podem configurar integrações.
            </p>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
