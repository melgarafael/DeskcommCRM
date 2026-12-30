import { notFound, redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { traduzir } from "@/lib/i18n/dicionario";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { createAdminClient } from "@/lib/supabase/admin";

import { PagamentosDeClientes } from "./_client";

export const dynamic = "force-dynamic";

/** As cobranças feitas aos clientes. `?cobranca=<id>` abre numa só: é onde a Central aponta. */
export default async function Page({ searchParams }: { searchParams: Promise<{ cobranca?: string | string[] }> }) {
  const user = await requireAuth();
  const org = await resolveActiveOrg(user);
  if (!org) redirect("/app");
  if (!(await moduloLigado(createAdminClient(), "link_de_pagamento", org.orgId))) notFound();
  const { cobranca } = await searchParams;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <div>
        <h1 className="text-xl font-semibold">{traduzir("Pagamentos de clientes", user.idioma)}</h1>
        <p className="text-sm text-text-muted">
          {traduzir("As cobranças enviadas aos clientes: o que foi pago, o que está aberto e o que precisa de conferência.", user.idioma)}
        </p>
      </div>
      <PagamentosDeClientes key={String(cobranca)} cobranca={typeof cobranca === "string" ? cobranca : null} />
    </div>
  );
}
