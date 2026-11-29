import "server-only";

import { moduloLigado } from "@/lib/instalacao/modulos";
import { empresaHabilitouAssistente } from "@/lib/organizacao/capacidades";
import { createAdminClient } from "@/lib/supabase/admin";

export async function assistenteHabilitado(orgId: string): Promise<boolean> {
  const db = createAdminClient();
  const { data, error } = await db.from("organizations").select("settings").eq("id", orgId).maybeSingle();
  return !error && empresaHabilitouAssistente(data?.settings) && await moduloLigado(db, "studio");
}
