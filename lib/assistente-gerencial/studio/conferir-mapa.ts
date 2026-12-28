import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import type { DadosDoPlano } from "../plano";
import { Impedimento } from "../preparar-plano";
export const avisoStudio =
  "O mapa mudou ou não está mais disponível. Reabra o espaço e peça uma nova revisão.";
export async function conferirMapa(org: string, studio: NonNullable<DadosDoPlano["studio"]>) {
  const { data, error } = await createAdminClient()
    .from("studio_spaces")
    .select("id,updated_at")
    .eq("organization_id", org)
    .eq("id", studio.id)
    .eq("updated_at", studio.versao)
    .maybeSingle();
  if (error || !data) throw new Impedimento(avisoStudio);
}
