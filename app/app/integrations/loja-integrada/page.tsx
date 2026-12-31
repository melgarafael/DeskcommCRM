/**
 * Tela de conexão da Loja Integrada (#5315).
 *
 * Diferente da Nuvemshop, não há OAuth: a plataforma não assina o corpo e o que
 * autentica o aviso é o segredo combinado no painel da loja, mandado no header
 * `x-loja-integrada-token`. A tela só coleta a chave da loja e o segredo; a
 * Server Action grava os dois em `tenant_integrations`, com o segredo cifrado
 * por `fn_encrypt_oauth`.
 *
 * Com o módulo `loja_integrada` desligado (o padrão de fábrica), a tela não
 * existe: `notFound()` antes de qualquer consulta, e a porta do menu some pelo
 * `modulo:` do catálogo de navegação.
 */
import Link from "next/link";
import { notFound } from "next/navigation";

import { ConexaoForm } from "./_components/ConexaoForm";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { loadAuthUser, resolveActiveOrg } from "@/lib/auth/server";
import { normalizarIdioma } from "@/lib/i18n/idiomas";
import { traduzir } from "@/lib/i18n/dicionario";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { CABECALHO_DA_LOJA, CABECALHO_DO_SEGREDO, PROVEDOR } from "@/lib/loja-integrada/config";
import { createAdminClient } from "@/lib/supabase/admin";
import { Storefront } from "@/lib/ui/icons";

interface IntegracaoRow {
  id: string;
  status: string;
  store_metadata: { store_id?: string } | null;
  updated_at: string | null;
}

async function loadIntegration(orgId: string): Promise<IntegracaoRow | null> {
  const admin = createAdminClient();
  const { data } = await admin
    .from("tenant_integrations")
    .select("id, status, store_metadata, updated_at")
    .eq("organization_id", orgId)
    .eq("provider", PROVEDOR)
    .maybeSingle();
  return (data as IntegracaoRow | null) ?? null;
}

export default async function LojaIntegradaIntegrationPage() {
  const admin = createAdminClient();
  if (!(await moduloLigado(admin, "loja_integrada"))) notFound();

  const user = await loadAuthUser();
  const activeOrg = user ? await resolveActiveOrg(user) : null;
  const idioma = normalizarIdioma(user?.locale ?? null);
  const integracao = activeOrg ? await loadIntegration(activeOrg.orgId) : null;

  const isAdmin =
    activeOrg?.role === "admin" || (user?.is_platform_admin === true && !user.support);
  const lojaConectada = integracao?.store_metadata?.store_id ?? null;

  return (
    <div className="mx-auto max-w-3xl space-y-6 p-6">
      <header className="flex items-start gap-4">
        <div className="rounded-md border border-border bg-surface p-3">
          <Storefront size={28} weight="duotone" className="text-muted-foreground" />
        </div>
        <div>
          <h1 className="text-xl font-semibold">{traduzir("Loja Integrada", idioma)}</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {traduzir(
              "Os pedidos da Loja Integrada entram no CRM e mudam de status quando a loja avisa que foram pagos, enviados ou cancelados.",
              idioma,
            )}
          </p>
        </div>
      </header>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            {lojaConectada
              ? traduzir("Conectado", idioma)
              : traduzir("Conectar Loja Integrada", idioma)}
            {lojaConectada ? <Badge variant="secondary">{integracao?.status}</Badge> : null}
          </CardTitle>
          <CardDescription>
            {lojaConectada
              ? `${traduzir("Loja", idioma)} #${lojaConectada}`
              : traduzir(
                  "Cole a chave da loja e o segredo que a Loja Integrada mostra no cadastro do webhook.",
                  idioma,
                )}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ConexaoForm storeAtual={lojaConectada} podeSalvar={isAdmin} idioma={idioma} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{traduzir("Endereço do webhook", idioma)}</CardTitle>
          <CardDescription>
            {traduzir(
              "Cadastre este endereço no painel da Loja Integrada e escolha os avisos de pedido criado e pedido atualizado.",
              idioma,
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-2 text-sm">
          <code className="block rounded-md bg-muted px-2 py-1 text-xs">
            /api/v1/webhooks/loja-integrada/pedido-criado
          </code>
          <code className="block rounded-md bg-muted px-2 py-1 text-xs">
            /api/v1/webhooks/loja-integrada/pedido-atualizado
          </code>
          <p className="text-xs text-muted-foreground">
            {traduzir("O segredo vai no header", idioma)}{" "}
            <code className="rounded-md bg-muted px-1 py-0.5 text-xs">{CABECALHO_DO_SEGREDO}</code>
            .
          </p>
          {/* A rota acha a loja por este header (ou pelo `loja_id` do corpo); sem
              nenhum dos dois, todo aviso volta 400 missing_store. */}
          <p className="text-xs text-muted-foreground">
            {traduzir("O número da loja vai no header", idioma)}{" "}
            <code className="rounded-md bg-muted px-1 py-0.5 text-xs">{CABECALHO_DA_LOJA}</code>
            {" "}
            {traduzir("(ou no campo loja_id do corpo do aviso).", idioma)}
          </p>
          <p className="text-xs text-muted-foreground">
            <Link className="underline" href="/app/settings/recursos">
              {traduzir("Ligar ou desligar a integração", idioma)}
            </Link>
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
