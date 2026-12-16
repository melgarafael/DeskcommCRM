import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { z } from "zod";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { roleAtLeast } from "@/lib/auth/types";
import { buscarNegociosParaProposta, negocioParaPropostaPorId } from "@/lib/propostas/buscar-negocios";
import { fusoDaOrganizacao, somarDiasNoFuso } from "@/lib/propostas/data-no-fuso";
import { buscarPadroesDaOrganizacao } from "@/lib/propostas/padroes-da-organizacao";
import { createClient } from "@/lib/supabase/server";

import { NewProposalClient } from "./_client";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Nova Proposta" };

export default async function NewProposalPage({
  searchParams,
}: {
  searchParams?: Promise<{ lead_id?: string | string[] }>;
}) {
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) redirect("/app");

  const podeCriar =
    roleAtLeast(activeOrg.role, "agent") &&
    (!user.support ||
      (user.support.status === "active" && user.support.access_mode === "full"));

  if (!podeCriar) {
    redirect("/app/proposals");
  }

  const sp = searchParams ? await searchParams : undefined;
  const leadId = z.string().uuid().safeParse(sp?.lead_id);

  const supabase = await createClient();
  const [leads, preselecionado, padroes, fuso] = await Promise.all([
    buscarNegociosParaProposta(supabase, activeOrg.orgId),
    leadId.success ? negocioParaPropostaPorId(supabase, activeOrg.orgId, leadId.data) : null,
    buscarPadroesDaOrganizacao(supabase, activeOrg.orgId),
    fusoDaOrganizacao(supabase, activeOrg.orgId),
  ]);

  return (
    <NewProposalClient
      initialLeads={leads}
      preselectedLead={preselecionado}
      validadePadrao={somarDiasNoFuso(new Date(), padroes.defaultValidDays, fuso)}
      podeDescartar={roleAtLeast(activeOrg.role, "manager")}
      podeConfigurarTelefones={roleAtLeast(activeOrg.role, "admin")}
    />
  );
}
