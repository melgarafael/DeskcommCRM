import type { SupabaseClient } from "@supabase/supabase-js";
import type { z } from "zod";

import { audit } from "@/lib/audit";
import type { availabilityPatchSchema } from "@/lib/schemas";

const SELECT_COLS =
  "user_id, is_available, capacity, capacity_unlimited, online_any_time, schedule, updated_at";

/**
 * Grava a disponibilidade de uma pessoa da equipe: plantão, capacidade e jornada.
 * Quem chama já decidiu que o ator PODE; aqui se confere que o alvo É da equipe.
 */
export async function gravarDisponibilidade(
  supabase: SupabaseClient,
  ctx: { organizationId: string; actorUserId: string; requestId: string },
  targetUserId: string,
  input: z.infer<typeof availabilityPatchSchema>,
): Promise<
  | { ok: true; row: Record<string, unknown> }
  | { ok: false; motivo: "fora_da_equipe" }
  | { ok: false; motivo: "erro"; detalhe: string }
> {
  const isSelf = targetUserId === ctx.actorUserId;

  // Manager alterando outro: alvo tem que ser membro da org (evita linha órfã;
  // a RLS permite manager inserir qualquer user_id da própria org).
  if (!isSelf) {
    const { data: member, error: memberErr } = await supabase
      .from("user_organizations")
      .select("user_id")
      .eq("organization_id", ctx.organizationId)
      .eq("user_id", targetUserId)
      .is("revoked_at", null)
      .maybeSingle();
    if (memberErr) return { ok: false, motivo: "erro", detalhe: memberErr.message };
    if (!member) return { ok: false, motivo: "fora_da_equipe" };
  }

  const now = new Date().toISOString();
  const patch: Record<string, unknown> = {
    organization_id: ctx.organizationId,
    user_id: targetUserId,
    updated_at: now,
  };
  if (input.is_available !== undefined) patch.is_available = input.is_available;
  if (input.capacity !== undefined) patch.capacity = input.capacity;
  if (input.capacity_unlimited !== undefined) patch.capacity_unlimited = input.capacity_unlimited;
  if (input.online_any_time !== undefined) patch.online_any_time = input.online_any_time;
  if (input.schedule !== undefined) patch.schedule = input.schedule;
  // ⚠️ AQUI ESCREVIA-SE `last_heartbeat_at = now`, e a coluna ficou.
  //
  // Ela se chama "último sinal de vida" e registrava, na verdade, o CLIQUE na
  // chave — nunca houve emissor de presença nenhum no produto. Enquanto o cron
  // de auto-offline existia, esse carimbo era o que o derrubava 15 min depois;
  // com o cron fora, virou escrita que ninguém lê.
  //
  // Parou de ser escrita, e a coluna NÃO foi removida: se alguém construir um
  // emissor de presença de verdade, ela é o lugar — e limpa, sem carimbos de
  // clique se fingindo de batida. Remover pediria migration e fecharia essa
  // porta enquanto a decisão está aberta (ver o PR do plantão).

  const { data: row, error } = await supabase
    .from("attendant_availability")
    .upsert(patch, { onConflict: "organization_id,user_id" })
    .select(SELECT_COLS)
    .single();

  if (error) return { ok: false, motivo: "erro", detalhe: error.message };

  void audit({
    action: "attendant.availability_changed",
    actorUserId: ctx.actorUserId,
    organizationId: ctx.organizationId,
    resourceType: "attendant_availability",
    resourceId: targetUserId,
    requestId: ctx.requestId,
    metadata: {
      target_user_id: targetUserId,
      changed_by_self: isSelf,
      fields_changed: Object.keys(input),
      is_available: input.is_available ?? null,
    },
  });

  return { ok: true, row };
}
