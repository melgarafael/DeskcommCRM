import { notFound, redirect } from "next/navigation";

import { CabecalhoDaSubTela } from "@/components/settings/CabecalhoDaSubTela";
import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK } from "@/lib/auth/types";
import { traduzir } from "@/lib/i18n/dicionario";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { createAdminClient } from "@/lib/supabase/admin";

import { ReceberPagamentos } from "./_client";

export const dynamic = "force-dynamic";

/** Receber pagamentos: a conta em que a empresa recebe dos clientes dela (ADR-0009). */
export default async function Page() {
  const user = await requireAuth();
  const org = await resolveActiveOrg(user);
  if (!org) redirect("/app");
  if (ROLE_RANK[org.role] < ROLE_RANK.admin) redirect("/403");
  if (!(await moduloLigado(createAdminClient(), "link_de_pagamento", org.orgId))) notFound();
  return (
    <div className="flex h-full flex-col gap-6 overflow-y-auto p-6">
      <CabecalhoDaSubTela titulo={traduzir("Receber pagamentos", user.idioma)} idioma={user.idioma}>
        <p className="max-w-2xl text-sm text-muted-foreground">
          {traduzir("Conecte a conta da sua empresa e cobre os clientes dentro da conversa. O dinheiro cai direto na sua conta.", user.idioma)}
        </p>
      </CabecalhoDaSubTela>
      <ReceberPagamentos />
    </div>
  );
}
