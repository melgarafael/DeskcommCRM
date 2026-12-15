/** Destinos da venda Google. A autorização e as opções de valor continuam globais. */
import type { SupabaseClient } from "@supabase/supabase-js";

export interface DestinoDeVendaGoogle {
  id: string;
  googleCustomerId: string;
  googleLoginCustomerId: string | null;
  googleActionId: string;
  enabled: boolean;
  configuredAt: string;
}

/** Inclui pausados: pausar uma conta não autoriza enviar suas vendas à conta global. */
export async function listarDestinosVendaGoogle(
  admin: SupabaseClient,
  organizationId: string,
): Promise<DestinoDeVendaGoogle[]> {
  const { data, error } = await admin
    .from("google_ads_purchase_destinations")
    .select(
      "id, google_customer_id, google_login_customer_id, google_action_id, enabled, configured_at",
    )
    .eq("organization_id", organizationId)
    .order("created_at", { ascending: true });
  if (error) throw new Error("Não foi possível ler os destinos de venda do Google Ads.");
  return (data ?? []).map((linha) => ({
    id: linha.id,
    googleCustomerId: linha.google_customer_id,
    googleLoginCustomerId: linha.google_login_customer_id,
    googleActionId: linha.google_action_id,
    enabled: linha.enabled,
    configuredAt: linha.configured_at,
  }));
}

/** Sem fanout: uma venda escolhe somente a conta exata do seu clique. */
export function selecionarDestinoVendaGoogle(
  destinos: DestinoDeVendaGoogle[],
  contaDoClique: string | undefined,
): DestinoDeVendaGoogle | null {
  return (
    destinos.find((destino) => destino.enabled && destino.googleCustomerId === contaDoClique) ??
    null
  );
}
