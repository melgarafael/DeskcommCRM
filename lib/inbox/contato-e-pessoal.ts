import type { SupabaseClient } from "@supabase/supabase-js";

import { createAdminClient } from "@/lib/supabase/admin";

/**
 * O contato está marcado como pessoal?
 *
 * A ficha pessoal de outra pessoa não vem na leitura com a sessão, e "não veio" não é "não é
 * pessoal": quando a linha falta, a marca sai pelo cliente do servidor, na mesma organização.
 * Devolve só a resposta, nunca a ficha. `organizationId` vem de fonte confiável (sessão, token).
 */
export async function contatoEhPessoal(
  supabase: SupabaseClient,
  organizationId: string,
  contactId: string,
): Promise<boolean> {
  const ler = async (db: SupabaseClient) => {
    const { data, error } = await db
      .from("contacts")
      .select("is_personal")
      .eq("id", contactId)
      .eq("organization_id", organizationId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data as { is_personal?: boolean } | null;
  };
  return ((await ler(supabase)) ?? (await ler(createAdminClient())))?.is_personal === true;
}
