import type { SupabaseClient } from "@supabase/supabase-js";

import { diaLocalISO } from "@/lib/agenda/fuso";

/** `AAAA-MM-DD` de agora, no fuso da empresa. */
export async function hojeNaEmpresa(admin: SupabaseClient, organizationId: string): Promise<string> {
  const { data } = await admin.from("organizations").select("timezone").eq("id", organizationId).maybeSingle();
  try {
    return diaLocalISO(new Date(), (data as { timezone?: string | null } | null)?.timezone || "America/Sao_Paulo");
  } catch {
    return diaLocalISO(new Date(), "America/Sao_Paulo");
  }
}
