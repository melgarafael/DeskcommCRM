import type { SupabaseClient } from "@supabase/supabase-js";
import { emitLeadActivity } from "@/lib/leads/activity-emitter";

/**
 * SE-011 - Voice AI Agents
 * Stubs para integracao com Retell / ElevenLabs / LiveKit
 */

export async function launchAgentCall(
  admin: SupabaseClient,
  organizationId: string,
  payload: {
    lead_id: string;
    script_id: string;
    phone_from: string;
    phone_to: string;
    provider?: string;
    agent_id?: string;
    contact_id?: string;
    enrollment_id?: string;
  },
) {
  // Validar que o script existe
  const { data: script } = await admin
    .from("voice_agent_scripts")
    .select("id")
    .eq("id", payload.script_id)
    .eq("organization_id", organizationId)
    .single();

  if (!script) {
    return { ok: false as const, error: "Script nao encontrado." };
  }

  const { data, error } = await admin
    .from("voice_agent_calls")
    .insert({
      organization_id: organizationId,
      lead_id: payload.lead_id,
      contact_id: payload.contact_id ?? null,
      enrollment_id: payload.enrollment_id ?? null,
      provider: payload.provider ?? "manual",
      agent_id: payload.agent_id ?? null,
      script_id: payload.script_id,
      phone_from: payload.phone_from,
      phone_to: payload.phone_to,
      status: "queued",
    })
    .select()
    .single();

  if (error) return { ok: false as const, error: error.message };

  return { ok: true as const, call: data };
}

export async function handleAgentWebhook(
  admin: SupabaseClient,
  organizationId: string,
  callId: string,
  payload: {
    status: string;
    duration_seconds?: number;
    qualification?: string;
    transcript?: string;
    summary?: string;
    meeting_scheduled?: boolean;
    meeting_at?: string;
    recording_url?: string;
    cost_cents?: number;
  },
) {
  const { data: call } = await admin
    .from("voice_agent_calls")
    .select("id, lead_id, organization_id")
    .eq("id", callId)
    .eq("organization_id", organizationId)
    .single();

  if (!call) return { ok: false as const, error: "Ligacao nao encontrada." };

  const updates: Record<string, unknown> = { status: payload.status };
  if (payload.duration_seconds !== undefined) updates.duration_seconds = payload.duration_seconds;
  if (payload.qualification !== undefined) updates.qualification = payload.qualification;
  if (payload.transcript !== undefined) updates.transcript = payload.transcript;
  if (payload.summary !== undefined) updates.summary = payload.summary;
  if (payload.meeting_scheduled !== undefined) updates.meeting_scheduled = payload.meeting_scheduled;
  if (payload.meeting_at !== undefined) updates.meeting_at = payload.meeting_at;
  if (payload.recording_url !== undefined) updates.recording_url = payload.recording_url;
  if (payload.cost_cents !== undefined) updates.cost_cents = payload.cost_cents;
  if (["completed", "failed", "no_answer", "voicemail"].includes(payload.status)) {
    updates.completed_at = new Date().toISOString();
  }

  const { error } = await admin
    .from("voice_agent_calls")
    .update(updates)
    .eq("id", callId);

  if (error) return { ok: false as const, error: error.message };

  // Emitir atividade no lead
  await emitLeadActivity(admin, {
    organizationId,
    leadId: call.lead_id,
    type: "cold_call_result",
    metadata: {
      callId,
      status: payload.status,
      qualification: payload.qualification ?? null,
      meetingScheduled: payload.meeting_scheduled ?? false,
    },
  });

  return { ok: true as const };
}
