import type { SupabaseClient } from "@supabase/supabase-js";
import { emitLeadActivity } from "@/lib/leads/activity-emitter";

interface InitiateCallInput {
  leadId: string;
  contactId?: string | null;
  phoneFrom: string;
  phoneTo: string;
  enrollmentId?: string | null;
  activityId?: string | null;
  provider?: "twilio" | "telnyx" | "browser";
  binaSmartEnabled?: boolean;
}

interface CompleteCallInput {
  status: "completed" | "failed" | "no_answer" | "busy";
  durationSeconds?: number;
  recordingUrl?: string;
  transcript?: string;
}

export async function initiateCall(
  admin: SupabaseClient,
  organizationId: string,
  input: InitiateCallInput,
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const { data, error } = await admin
    .from("voice_calls")
    .insert({
      organization_id: organizationId,
      lead_id: input.leadId,
      contact_id: input.contactId ?? null,
      enrollment_id: input.enrollmentId ?? null,
      activity_id: input.activityId ?? null,
      provider: input.provider ?? "browser",
      phone_from: input.phoneFrom,
      phone_to: input.phoneTo,
      bina_smart: input.binaSmartEnabled ?? false,
      status: "queued",
    })
    .select("id")
    .single();

  if (error) return { ok: false, error: "Erro ao criar ligacao." };
  return { ok: true, id: data.id };
}

export async function completeCall(
  admin: SupabaseClient,
  organizationId: string,
  callId: string,
  input: CompleteCallInput,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const { error } = await admin
    .from("voice_calls")
    .update({
      status: input.status,
      duration_seconds: input.durationSeconds ?? null,
      recording_url: input.recordingUrl ?? null,
      transcript: input.transcript ?? null,
      completed_at: new Date().toISOString(),
    })
    .eq("id", callId)
    .eq("organization_id", organizationId);

  if (error) return { ok: false, error: "Erro ao atualizar ligacao." };

  const { data: call } = await admin
    .from("voice_calls")
    .select("lead_id, contact_id")
    .eq("id", callId)
    .single();

  if (call) {
    await emitLeadActivity(admin, {
      organizationId,
      leadId: call.lead_id,
      contactId: call.contact_id,
      type: "cold_call_result",
      sourceModule: "voice_calls",
      sourceId: callId,
      actor: { type: "webhook_source" as const, id: callId },
      reason: `Ligacao ${input.status}`,
      payload: {
        callId,
        status: input.status,
        durationSeconds: input.durationSeconds,
      },
    });
  }

  return { ok: true };
}
