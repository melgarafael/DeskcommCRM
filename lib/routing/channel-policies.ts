import type { SupabaseClient } from "@supabase/supabase-js";
import { nomesDosAtendentes } from "@/lib/users/nome-do-atendente";
import { PROVIDERS_DE_MENSAGEM } from "@/lib/channels/capabilities";
import type { RoutingMode } from "@/lib/schemas/routing";
import { rotuloDoMembro } from "@/lib/users/rotulo-do-atendente";

export interface ChannelRoutingSettings {
  channels: Array<{
    id: string; display_name: string | null; phone_number: string | null; user_ids: string[];
    mode: "legacy_unconfigured" | "restricted" | "restricted_empty";
    /** Modo próprio do NÚMERO (#2331). null = sem regra própria, herda a organização. */
    distribution_mode: RoutingMode | null;
    /** Atendente de destino padrão do NÚMERO (#2331). null = sem destino padrão. */
    default_assignee_user_id: string | null;
    /**
     * "Esperar a IA qualificar antes de distribuir" (#3966): o prazo máximo, em
     * minutos. null/ausente = opção desligada, que é o padrão de fábrica.
     */
    ai_wait_minutes?: number | null;
    sector_id?: string | null;
  }>;
  members: Array<{ id: string; name: string }>;
}
export async function loadChannelRoutingSettings(db: SupabaseClient, org: string): Promise<ChannelRoutingSettings> {
  const results = await Promise.all([
    db.from("channel_sessions").select("id, display_name, phone_number").eq("organization_id", org).is("archived_at", null).in("provider", [...PROVIDERS_DE_MENSAGEM]).order("created_at"),
    db.from("user_organizations").select("user_id").eq("organization_id", org).is("revoked_at", null).in("role", ["agent", "manager", "admin"]),
    db.from("channel_routing_policies").select("id, channel_session_id, distribution_mode, default_assignee_user_id, ai_wait_minutes, sector_id, has_manager_rule").eq("organization_id", org),
    db.from("channel_routing_responsibles").select("policy_id, user_id").eq("organization_id", org),
  ]);
  for (const result of results) if (result.error) throw new Error(result.error.message);
  const channels = results[0].data ?? [];
  const members = results[1].data ?? [];
  const policies = results[2].data ?? [];
  const responsibles = results[3].data ?? [];
  const ids = members.map((m) => String(m.user_id));
  const names = await nomesDosAtendentes(org, ids);
  return {
    channels: channels.map((c) => {
      const policy = policies.find((p) => p.channel_session_id === c.id);
      const user_ids = policy ? responsibles.filter((r) => r.policy_id === policy.id && ids.includes(r.user_id)).map((r) => String(r.user_id)) : [];
      const distribution_mode = (policy?.distribution_mode ?? null) as RoutingMode | null;
      const default_assignee_user_id = policy?.default_assignee_user_id ? String(policy.default_assignee_user_id) : null;
      // (#5381) A linha que sobrou do reset do gestor guarda só o que é de admin
      // (`ai_wait_minutes`, `sector_id`): ela não é regra de ninguém, e o número
      // voltou a usar a organização. `!== false` mantém a leitura de sempre para
      // quem instalou antes da coluna existir. Sem linha nenhuma também não há
      // regra de gestor — é o estado de fábrica, `legacy_unconfigured`.
      const temRegraDoGestor =
        !!policy && (policy as { has_manager_rule?: boolean }).has_manager_rule !== false;
      return { id: c.id, display_name: c.display_name, phone_number: c.phone_number, user_ids,
        mode: !temRegraDoGestor ? "legacy_unconfigured" : user_ids.length ? "restricted" : "restricted_empty",
        distribution_mode, default_assignee_user_id,
        sector_id: policy?.sector_id ?? null,
        ai_wait_minutes: (policy as { ai_wait_minutes?: number | null } | undefined)?.ai_wait_minutes ?? null };
    }),
    members: ids.map((id) => ({ id, name: rotuloDoMembro({ full_name: names.get(id), user_id: id }) })),
  };
}
