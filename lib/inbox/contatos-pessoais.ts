import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * IDs viajam dentro do filtro `in` do PostgREST. O teto evita ultrapassar a
 * linha de requisição dos proxies comuns sem remover o filtro de organização.
 */
const ORCAMENTO_DE_IDS_NA_URL = 5_000;

export function idsQueCabemNaURL(ids: string[]): string[] {
  const cabem: string[] = [];
  let bytes = 0;
  for (const id of ids) {
    const custo = id.length + 1;
    if (bytes + custo > ORCAMENTO_DE_IDS_NA_URL) break;
    cabem.push(id);
    bytes += custo;
  }
  return cabem;
}

/** Primitiva compartilhada por Inbox, contagens e Studio. */
export async function idsDeContatosPessoais(
  supabase: SupabaseClient,
  organizationId: string,
): Promise<string[]> {
  const { data } = await supabase
    .from("contacts")
    // Service role bypassa RLS: o filtro explícito continua obrigatório.
    .select("id")
    .eq("organization_id", organizationId)
    .eq("is_personal", true)
    .limit(500);
  return idsQueCabemNaURL((data ?? []).map((contato) => (contato as { id: string }).id));
}
