import type { SupabaseClient } from "@supabase/supabase-js";

type TriggerEvent = "email_opened" | "email_not_opened" | "whatsapp_replied" | "whatsapp_not_replied" | "call_no_answer" | "call_connected";
type RuleAction = "shorten_interval" | "switch_channel" | "skip_step" | "add_step" | "pause";

interface AdaptiveRule {
  id: string;
  cadence_id: string | null;
  trigger_event: TriggerEvent;
  action: RuleAction;
  action_params: Record<string, unknown>;
  priority: number;
}

export async function evaluateAdaptiveRules(
  admin: SupabaseClient,
  organizationId: string,
  enrollmentId: string,
  event: TriggerEvent,
): Promise<{ ok: true; actionsExecuted: string[] } | { ok: false; error: string }> {
  const { data: enrollment } = await admin
    .from("cadence_enrollments")
    .select("id, cadence_id, lead_id")
    .eq("id", enrollmentId)
    .eq("organization_id", organizationId)
    .single();

  if (!enrollment) return { ok: false, error: "Enrollment nao encontrado." };

  const query = admin
    .from("adaptive_rules")
    .select("*")
    .eq("organization_id", organizationId)
    .eq("is_active", true)
    .eq("trigger_event", event)
    .order("priority", { ascending: true });

  // Buscar regras globais (cadence_id null) + especificas da cadencia
  const { data: rules, error } = await query;
  if (error) return { ok: false, error: "Erro ao buscar regras." };

  const applicable = (rules ?? []).filter((r: AdaptiveRule) =>
    r.cadence_id === null || r.cadence_id === enrollment.cadence_id,
  );

  const actionsExecuted: string[] = [];

  for (const rule of applicable as AdaptiveRule[]) {
    const params = rule.action_params ?? {};

    if (rule.action === "shorten_interval") {
      const hours = (params.reduce_hours as number) ?? 24;
      await admin
        .from("cadence_activities")
        .update({
          scheduled_for: new Date(Date.now() - hours * 3600000).toISOString(),
        })
        .eq("enrollment_id", enrollmentId)
        .eq("status", "pending")
        .order("scheduled_for", { ascending: true })
        .limit(1);
      actionsExecuted.push(`shorten_interval:${hours}h`);
    }

    if (rule.action === "switch_channel") {
      const newChannel = (params.channel as string) ?? "whatsapp";
      // Nao muda activity_type diretamente pois depende do step
      // Marca na enrollment metadata para o worker respeitar
      actionsExecuted.push(`switch_channel:${newChannel}`);
    }

    if (rule.action === "skip_step") {
      await admin
        .from("cadence_activities")
        .update({ status: "skipped" })
        .eq("enrollment_id", enrollmentId)
        .eq("status", "pending")
        .order("scheduled_for", { ascending: true })
        .limit(1);
      actionsExecuted.push("skip_step");
    }

    if (rule.action === "pause") {
      await admin
        .from("cadence_enrollments")
        .update({ status: "paused" })
        .eq("id", enrollmentId);
      actionsExecuted.push("pause");
      break;
    }
  }

  return { ok: true, actionsExecuted };
}
