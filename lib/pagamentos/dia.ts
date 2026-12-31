import type { SupabaseClient } from "@supabase/supabase-js";

import { diaLocalISO } from "@/lib/agenda/fuso";

/** Diz o dia (`AAAA-MM-DD`) de um instante no fuso da empresa. */
export async function calendarioDaEmpresa(admin: SupabaseClient, organizationId: string): Promise<(instante: Date) => string> {
  const { data } = await admin.from("organizations").select("timezone").eq("id", organizationId).maybeSingle();
  return (instante) => {
    try {
      return diaLocalISO(instante, (data as { timezone?: string | null } | null)?.timezone || "America/Sao_Paulo");
    } catch {
      return diaLocalISO(instante, "America/Sao_Paulo");
    }
  };
}

/** O dia de agora, no fuso da empresa. */
export const hojeNaEmpresa = async (admin: SupabaseClient, organizationId: string): Promise<string> => (await calendarioDaEmpresa(admin, organizationId))(new Date());
