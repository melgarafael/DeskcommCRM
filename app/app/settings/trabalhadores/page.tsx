import { notFound, redirect } from "next/navigation";

import { CabecalhoDaSubTela } from "@/components/settings/CabecalhoDaSubTela";
import { Configuracao } from "@/components/trabalhadores/Configuracao";
import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK } from "@/lib/auth/types";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

/** Liga os trabalhadores nesta empresa. Só existe com o módulo instalado no servidor. */
export default async function Page() {
  const user = await requireAuth();
  const org = await resolveActiveOrg(user);
  if (!org) redirect("/app");
  if (ROLE_RANK[org.role] < ROLE_RANK.admin) redirect("/403");
  if (!(await moduloLigado(createAdminClient(), "trabalhadores", org.orgId))) notFound();
  return (
    <>
      <div className="mx-auto w-full max-w-3xl px-6 pt-6">
        <CabecalhoDaSubTela idioma={user.idioma} />
      </div>
      <Configuracao />
    </>
  );
}
