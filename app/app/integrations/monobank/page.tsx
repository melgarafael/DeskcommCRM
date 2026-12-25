/**
 * Tela da conta monobank da empresa (Ucrânia): o token do link de pagamento e a
 * fiscalização. Só administrador; empresa de outro país vê o porquê.
 */
import { notFound } from "next/navigation";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { loadAuthUser, resolveActiveOrg } from "@/lib/auth/server";
import { traduzir } from "@/lib/i18n/dicionario";
import { normalizarIdioma } from "@/lib/i18n/idiomas";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { FISCAL_PADRAO, PROVEDOR_DA_MONO, lerCredencialDaMono } from "@/lib/pagamentos/monobank-cobranca";
import { provedorDoPais } from "@/lib/pagamentos/vocabulario";
import { createAdminClient } from "@/lib/supabase/admin";

import { FormDaMono } from "./_form";

export default async function MonobankPage() {
  const admin = createAdminClient();
  if (!(await moduloLigado(admin, "link_de_pagamento"))) notFound();

  const user = await loadAuthUser();
  const org = user ? await resolveActiveOrg(user) : null;
  if (!org) notFound();
  const idioma = normalizarIdioma(user?.locale ?? null);
  const isAdmin = org.role === "admin" || (user?.is_platform_admin === true && !user.support);
  const ucraniana = provedorDoPais(org.country) === PROVEDOR_DA_MONO;
  const credencial = ucraniana && isAdmin ? await lerCredencialDaMono(admin, org.orgId) : null;

  return (
    <div className="mx-auto max-w-3xl space-y-6 p-6">
      <header>
        <h1 className="text-xl font-semibold">monobank</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {traduzir("Gere links de pagamento em hryvnias na conversa e veja o negócio ser marcado quando o cliente pagar.", idioma)}
        </p>
      </header>
      <Card>
        <CardHeader>
          <CardTitle>
            {credencial ? traduzir("Conectado", idioma) : traduzir("Conectar monobank", idioma)}
          </CardTitle>
          {!ucraniana || !isAdmin ? (
            <CardDescription>
              {!ucraniana
                ? traduzir("O monobank está disponível só para empresas da Ucrânia.", idioma)
                : traduzir("Somente administradores podem conectar integrações.", idioma)}
            </CardDescription>
          ) : null}
        </CardHeader>
        {ucraniana && isAdmin ? (
          <CardContent>
            <FormDaMono
              inicial={{ conectada: credencial !== null, fiscal: credencial?.fiscal ?? FISCAL_PADRAO }}
            />
          </CardContent>
        ) : null}
      </Card>
    </div>
  );
}
