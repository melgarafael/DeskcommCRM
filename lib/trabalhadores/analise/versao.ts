import type { SupabaseClient } from "@supabase/supabase-js";

import { buscaEmLotes } from "@/lib/supabase/em-lotes";

/** A versão do agente que respondeu o que o achado cita. */
export type VersaoDoAgente =
  | { situacao: "conhecida"; id: string; numero: number; agente: { id: string; nome: string } }
  /** A IA respondeu, mas não há registro de com qual versão, foram duas, ou ela foi apagada. */
  | { situacao: "desconhecida" };

/** Id da versão → versão. O que não está aqui é desconhecido: nunca se supõe que era a atual. */
export async function versoesConhecidas(
  admin: SupabaseClient, orgId: string, ids: readonly (string | null)[],
): Promise<(id: string | null) => VersaoDoAgente> {
  const versoes = await buscaEmLotes<{ id: string; version_number: number; agent_id: string }>([...new Set(ids.flatMap((id) => id ?? []))], (lote) =>
    admin.from("ai_agent_versions").select("id, version_number, agent_id").eq("organization_id", orgId).in("id", lote),
  );
  if (versoes.error) throw new Error(`versões do agente: ${versoes.error.message}`);
  const agentes = await buscaEmLotes<{ id: string; name: string }>([...new Set(versoes.data.map((v) => v.agent_id))], (lote) =>
    admin.from("ai_agents").select("id, name").eq("organization_id", orgId).in("id", lote),
  );
  if (agentes.error) throw new Error(`agentes: ${agentes.error.message}`);
  const nome = new Map(agentes.data.map((a) => [a.id, a.name]));
  const conhecidas = new Map(versoes.data.map((v) => [v.id, v]));
  return (id) => {
    const v = id && conhecidas.get(id);
    return v
      ? { situacao: "conhecida", id: v.id, numero: v.version_number, agente: { id: v.agent_id, nome: nome.get(v.agent_id) ?? "" } }
      : { situacao: "desconhecida" };
  };
}
