import type { createClient } from "@/lib/supabase/server";

import { configDoFunil } from "./regras";

export type ClienteDoColdCall = Awaited<ReturnType<typeof createClient>>;

/**
 * O funil de cold call da organização, com a leitura de `settings.cold_call` que diz que ele é
 * um funil de cold call. Fica fora da rota porque o `PUT /api/v1/cold-call/roteiros` precisa da
 * mesma procura, e duas cópias divergiriam.
 */
export async function funilDoColdCall(supabase: ClienteDoColdCall, orgId: string) {
  const { data, error } = await supabase
    .from("crm_pipelines")
    .select("id, name, slug, description, position, is_default, settings")
    .eq("organization_id", orgId)
    .eq("is_archived", false);
  if (error) throw new Error(error.message);
  for (const funil of data ?? []) {
    const config = configDoFunil(funil.settings);
    if (config) return { funil, config };
  }
  return null;
}
