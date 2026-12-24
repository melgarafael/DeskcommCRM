import type { SupabaseClient } from "@supabase/supabase-js";

import { createAdminClient } from "@/lib/supabase/admin";
import { COLUNA_DA_MARCA_POR_TABELA } from "@/lib/supabase/sem-pessoal";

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

/** Tabela sem campo de marca: a linha é pessoal quando o contato dela é. */
const MARCA_VEM_DO_CONTATO: ReadonlySet<string> = new Set(["calendar_appointments"]);

/** Quantos ids vão em cada consulta: o `.in` viaja no endereço, que tem tamanho máximo. */
const IDS_POR_CONSULTA = 100;

/**
 * Dos `ids` de `tabela`, os que são de contato pessoal. Para rota que responde a token por um caminho
 * que não passa pelo cliente recortado dele (`lib/supabase/sem-pessoal.ts`): RPC, SQL direto ou tabela
 * fora do recorte. Lança se a leitura falha: sem saber a marca, não há resposta.
 */
export async function pessoaisEntre(
  organizationId: string,
  tabela: string,
  ids: Iterable<unknown>,
): Promise<Set<string>> {
  const coluna = COLUNA_DA_MARCA_POR_TABELA.get(tabela);
  if (!coluna && !MARCA_VEM_DO_CONTATO.has(tabela)) throw new Error(`tabela sem marca de contato pessoal: ${tabela}`);
  const unicos = [...new Set(ids)].filter((id): id is string => typeof id === "string" && id !== "");
  const pessoais = new Set<string>();
  for (let i = 0; i < unicos.length; i += IDS_POR_CONSULTA) {
    let consulta = createAdminClient()
      .from(tabela)
      .select(coluna ? "id" : "id, contact_id")
      .eq("organization_id", organizationId);
    if (coluna) consulta = consulta.eq(coluna, true);
    const { data, error } = await consulta.in("id", unicos.slice(i, i + IDS_POR_CONSULTA));
    if (error) throw new Error(error.message);
    const linhas = (data ?? []) as unknown as Array<{ id: string; contact_id?: string | null }>;
    const contatos = coluna
      ? null
      : await pessoaisEntre(organizationId, "contacts", linhas.map((l) => l.contact_id));
    for (const l of linhas) if (!contatos || contatos.has(String(l.contact_id))) pessoais.add(l.id);
  }
  return pessoais;
}

/**
 * As `linhas` sem as de contato pessoal. `vinculos` diz que coluna da linha aponta para que tabela:
 * `{ contact_id: "contacts", lead_id: "crm_leads" }`. Basta um vínculo pessoal para a linha sair.
 */
export async function semLinhasPessoais<T extends object>(
  organizationId: string,
  linhas: T[],
  vinculos: Record<string, string>,
): Promise<T[]> {
  let restantes = linhas;
  for (const [coluna, tabela] of Object.entries(vinculos)) {
    const valor = (linha: T) => (linha as Record<string, unknown>)[coluna];
    const pessoais = await pessoaisEntre(organizationId, tabela, restantes.map(valor));
    restantes = restantes.filter((linha) => !pessoais.has(String(valor(linha))));
  }
  return restantes;
}
