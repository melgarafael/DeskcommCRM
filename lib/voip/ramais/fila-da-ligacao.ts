/**
 * PARA QUEM TOCA UMA LIGAÇÃO DO "TIME HUMANO"?
 *
 * A régua é a da Distribuição de atendimento, a mesma das conversas: disponível, dentro do
 * horário e com folga (`loadEligibleAttendants`), na ordem do modo da empresa
 * (`lib/routing/decide.ts`). O que a ligação acrescenta é só poder TOCAR: a pessoa tem
 * ramal e está com o CRM aberto.
 *
 * - Rodízio e menor carga: um por vez, na ordem que o modo daria.
 * - Manual: a conversa espera alguém assumir; a ligação não tem como esperar, então toca em
 *   todos ao mesmo tempo e fica com quem atender, que é o "Assumir" do telefone.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { selectByLoad, selectRoundRobin, type RoutingCandidate } from "@/lib/routing/decide";
import { loadEligibleAttendants } from "@/lib/routing/eligibles";
import { routingConfigSchema, type RoutingMode } from "@/lib/schemas/routing";

import { endpointDoNavegador } from "./objetos";

/** Quem liga não espera a equipe inteira: depois do terceiro, desiste. */
export const MAXIMO_DE_VEZES = 3;

/** Pura: os grupos que tocam, em ordem. Dentro do grupo, toca junto. */
export function gruposQueTocam(
  modo: RoutingMode,
  elegiveis: readonly RoutingCandidate[],
  ramalDaPessoa: ReadonlyMap<string, string>,
): string[][] {
  let restantes = elegiveis.filter((c) => ramalDaPessoa.has(c.userId));
  if (restantes.length === 0) return [];
  if (modo === "manual") return [restantes.map((c) => ramalDaPessoa.get(c.userId)!)];
  const grupos: string[][] = [];
  while (restantes.length > 0 && grupos.length < MAXIMO_DE_VEZES) {
    const vez = modo === "load" ? selectByLoad(restantes) : selectRoundRobin(restantes);
    if (!vez) break;
    grupos.push([ramalDaPessoa.get(vez)!]);
    restantes = restantes.filter((c) => c.userId !== vez);
  }
  return grupos;
}

/** O formato que [ramal-toca] lê: grupos separados por "^", todas as abas de cada pessoa. */
export function filaDoDialplan(grupos: readonly (readonly string[])[]): string {
  return grupos
    .map((ids) => ids.map((id) => `\${PJSIP_DIAL_CONTACTS(${endpointDoNavegador(id)})}`).join("&"))
    .join("^");
}

/**
 * O rodízio olha a última CONVERSA recebida, e atender ligação não mexe nela: sem isto a
 * mesma pessoa tocaria primeiro em todas. Vale o mais recente entre a conversa e a ligação.
 */
export function comUltimaLigacao(
  elegiveis: readonly RoutingCandidate[],
  ligacoes: ReadonlyArray<{ owner_user_id: string | null; started_at: string }>,
): RoutingCandidate[] {
  const ultima = new Map<string, number>();
  for (const l of ligacoes) {
    if (!l.owner_user_id) continue;
    ultima.set(l.owner_user_id, Math.max(ultima.get(l.owner_user_id) ?? 0, Date.parse(l.started_at)));
  }
  return elegiveis.map((c) => {
    const ligacao = ultima.get(c.userId);
    return ligacao === undefined ? c : { ...c, lastAssignedAt: Math.max(c.lastAssignedAt ?? 0, ligacao) };
  });
}

export async function gruposDaEquipe(
  admin: SupabaseClient,
  organizationId: string,
  comCrmAberto: ReadonlySet<string>,
  agora: Date,
): Promise<string[][]> {
  const [org, ramais, ligacoes, elegiveis] = await Promise.all([
    admin.from("organizations").select("settings").eq("id", organizationId).maybeSingle(),
    admin.from("voip_ramais").select("id, user_id").eq("organization_id", organizationId).eq("is_active", true),
    admin
      .from("voice_calls")
      .select("owner_user_id, started_at")
      .eq("organization_id", organizationId)
      .eq("provider", "sip")
      .eq("direction", "inbound")
      .not("owner_user_id", "is", null)
      .order("started_at", { ascending: false })
      .limit(200),
    loadEligibleAttendants(admin, organizationId, agora, { kind: "organization_summary" }),
  ]);
  if (org.error) throw new Error(org.error.message);
  if (ramais.error) throw new Error(ramais.error.message);
  if (ligacoes.error) throw new Error(ligacoes.error.message);
  const lida = routingConfigSchema.safeParse((org.data?.settings as { routing?: unknown } | null)?.routing ?? {});
  const ramalDaPessoa = new Map(
    ((ramais.data ?? []) as Array<{ id: string; user_id: string }>)
      .filter((r) => comCrmAberto.has(r.id))
      .map((r) => [r.user_id, r.id]),
  );
  return gruposQueTocam(lida.success ? lida.data.mode : "manual", comUltimaLigacao(elegiveis, ligacoes.data ?? []), ramalDaPessoa);
}
