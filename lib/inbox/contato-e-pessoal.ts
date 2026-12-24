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

/** Dos `ids` de `tabela`, os que existem na organização e cuja marca de contato pessoal é `pessoal`. */
async function idsPelaMarca(
  organizationId: string,
  tabela: string,
  ids: Iterable<unknown>,
  pessoal: boolean,
): Promise<Set<string>> {
  const coluna = COLUNA_DA_MARCA_POR_TABELA.get(tabela);
  if (!coluna && !MARCA_VEM_DO_CONTATO.has(tabela)) throw new Error(`tabela sem marca de contato pessoal: ${tabela}`);
  const unicos = [...new Set(ids)].filter((id): id is string => typeof id === "string" && id !== "");
  const achados = new Set<string>();
  for (let i = 0; i < unicos.length; i += IDS_POR_CONSULTA) {
    let consulta = createAdminClient()
      .from(tabela)
      .select(coluna ? "id" : "id, contact_id")
      .eq("organization_id", organizationId);
    if (coluna) consulta = consulta.eq(coluna, pessoal);
    const { data, error } = await consulta.in("id", unicos.slice(i, i + IDS_POR_CONSULTA));
    if (error) throw new Error(error.message);
    const linhas = (data ?? []) as unknown as Array<{ id: string; contact_id?: string | null }>;
    const contatos = coluna
      ? null
      : await pessoaisEntre(organizationId, "contacts", linhas.map((l) => l.contact_id));
    for (const l of linhas) if (!contatos || contatos.has(String(l.contact_id)) === pessoal) achados.add(l.id);
  }
  return achados;
}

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
  return idsPelaMarca(organizationId, tabela, ids, true);
}

/**
 * As `linhas` sem as de contato pessoal. `vinculos` diz que coluna da linha aponta para que tabela:
 * `{ contact_id: "contacts", lead_id: "crm_leads" }`. Basta um vínculo pessoal para a linha sair, e o
 * vínculo com registro que não existe na organização conta como pessoal: não dá para saber de quem era.
 */
export async function semLinhasPessoais<T extends object>(
  organizationId: string,
  linhas: T[],
  vinculos: Record<string, string>,
): Promise<T[]> {
  let restantes = linhas;
  for (const [coluna, tabela] of Object.entries(vinculos)) {
    const valor = (linha: T) => (linha as Record<string, unknown>)[coluna];
    const comuns = await idsPelaMarca(organizationId, tabela, restantes.map(valor), false);
    restantes = restantes.filter((linha) => !valor(linha) || comuns.has(String(valor(linha))));
  }
  return restantes;
}

/** Registro que aponta para outros (auditoria, execução, evento): o tipo do recurso dele → a tabela. */
const TABELA_DO_RECURSO: Readonly<Record<string, string>> = {
  contact: "contacts",
  contacts: "contacts",
  lead: "crm_leads",
  crm_lead: "crm_leads",
  crm_leads: "crm_leads",
  conversation: "conversations",
  conversations: "conversations",
  crm_proposals: "crm_proposals",
  crm_task: "crm_tasks",
  crm_tasks: "crm_tasks",
  demanda: "demandas",
  followup_enrollment: "followup_enrollments",
  cron_job: "cron_jobs",
  calendar_appointment: "calendar_appointments",
};
/** A chave do detalhe em JSON → a tabela. O valor é um id ou uma lista deles. */
const TABELA_DO_ID_NO_DETALHE: Readonly<Record<string, string>> = {
  contact_id: "contacts",
  contato_id: "contacts",
  merged_contact_ids: "contacts",
  secondary_contact_ids: "contacts",
  candidates: "contacts",
  lead_id: "crm_leads",
  cloned_lead_id: "crm_leads",
  lead_ids: "crm_leads",
  redacted_lead_ids: "crm_leads",
  conversation_id: "conversations",
  demanda_id: "demandas",
  appointment_id: "calendar_appointments",
};
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Uma linha do banco para a qual um registro aponta: `<tabela>:<id>`. */
export type Alvo = `${string}:${string}`;

/** Os alvos de um registro: o recurso dele e os ids do detalhe em JSON. */
export function alvosDoRegistro(recurso: unknown, id: unknown, detalhe: unknown): Alvo[] {
  const campos = (detalhe ?? {}) as Record<string, unknown>;
  const pares: Array<[string | undefined, unknown]> = [
    [TABELA_DO_RECURSO[String(recurso)], id],
    ...Object.entries(TABELA_DO_ID_NO_DETALHE).flatMap(([chave, tabela]) =>
      [campos[chave]].flat().map((valor): [string, unknown] => [tabela, valor]),
    ),
  ];
  return pares.flatMap(([tabela, valor]): Alvo[] =>
    tabela && typeof valor === "string" && UUID.test(valor) ? [`${tabela}:${valor.toLowerCase()}`] : [],
  );
}

/** Dos `alvos`, os que existem na organização e cuja marca de contato pessoal é `pessoal`. */
export async function alvosPelaMarca(organizationId: string, alvos: Alvo[], pessoal: boolean): Promise<Set<Alvo>> {
  const porTabela = new Map<string, string[]>();
  for (const alvo of alvos) {
    const [tabela, id] = alvo.split(":") as [string, string];
    porTabela.set(tabela, [...(porTabela.get(tabela) ?? []), id]);
  }
  const achados = new Set<Alvo>();
  for (const [tabela, ids] of porTabela) {
    for (const id of await idsPelaMarca(organizationId, tabela, ids, pessoal)) achados.add(`${tabela}:${id}`);
  }
  return achados;
}
