/**
 * Core handlers para /api/v1/appointments — agendamento (Google Calendar).
 *
 * Usado tanto pelas rotas REST (CRUD manual no CRM, client de sessão) quanto
 * pelas tools MCP (agente de WhatsApp, `createAdminClient()` — RLS bypassada,
 * por isso todo query filtra `organization_id` explicitamente, mesmo padrão
 * de `app/api/v1/leads/_handler.ts`).
 *
 * Modelo: UM calendário Google por organização (calendário `primary` da conta
 * conectada). A tabela `appointments` é a réplica local — toda escrita grava
 * aqui primeiro (fonte de verdade imediata para o agente/CRM) e tenta
 * empurrar pro Google de forma síncrona; se o Google falhar/estiver
 * desconectado, a linha fica com `external_sync_status='pending'` e o worker
 * periódico (`lib/google-calendar/sync.ts`) tenta de novo depois — a
 * confirmação ao usuário nunca fica refém da disponibilidade do Google.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { ApiError } from "@/lib/api/types";
import type { Actor, HandlerCtx } from "@/lib/api/handlers/types";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import { getValidAccessToken } from "@/lib/google-calendar/tokens";
import { GoogleCalendarApiClient, GoogleCalendarApiError } from "@/lib/google-calendar/api-client";
import type { CreateAppointmentInput, UpdateAppointmentInput } from "@/lib/schemas/appointments";

type SB = SupabaseClient;

const APPOINTMENT_COLS = "*";

function actorAuditPayload(actor: Actor): {
  actorUserId: string | null;
  metadataActor: Record<string, unknown>;
} {
  if (actor.type === "user") {
    return { actorUserId: actor.id, metadataActor: { actor_type: "user" } };
  }
  if (actor.type === "webhook_source") {
    return {
      actorUserId: null,
      metadataActor: { actor_type: "webhook_source", actor_id: actor.id },
    };
  }
  return {
    actorUserId: null,
    metadataActor: {
      actor_type: "ai_agent",
      actor_id: actor.id,
      ...(actor.api_token_id ? { actor_api_token_id: actor.api_token_id } : {}),
    },
  };
}

async function emitAppointmentEvent(
  supabase: SB,
  ctx: HandlerCtx,
  eventType: string,
  appointment: Record<string, unknown>,
): Promise<void> {
  const a = actorAuditPayload(ctx.actor);
  const { error } = await supabase.rpc("emit_event", {
    p_event_type: eventType,
    p_entity_kind: "appointment",
    p_entity_id: appointment.id,
    p_payload: {
      title: appointment.title,
      starts_at: appointment.starts_at,
      ends_at: appointment.ends_at,
      status: appointment.status,
      contact_id: appointment.contact_id ?? null,
    },
    p_metadata: { request_id: ctx.requestId, ...a.metadataActor },
    p_organization_id: ctx.organization_id,
  });
  if (error) console.error(`[appointment] emit_event(${eventType}) failed`, error.message);
}

// ---------------------------------------------------------------------------
// availability
// ---------------------------------------------------------------------------

export interface AvailabilityConflict {
  id: string;
  title: string;
  starts_at: string;
  ends_at: string;
}

/**
 * Overlap: A.starts < B.ends AND A.ends > B.starts. Lê da réplica local — não
 * chama o Google (o calendário local é a fonte de verdade de disponibilidade
 * do produto; ver cabeçalho do arquivo).
 */
export async function findAvailabilityConflicts(
  supabase: SB,
  ctx: HandlerCtx,
  startsAt: string,
  endsAt: string,
  excludeId?: string,
): Promise<AvailabilityConflict[]> {
  let query = supabase
    .from("appointments")
    .select("id, title, starts_at, ends_at")
    .eq("organization_id", ctx.organization_id)
    .neq("status", "cancelled")
    .lt("starts_at", endsAt)
    .gt("ends_at", startsAt);

  if (excludeId) query = query.neq("id", excludeId);

  const { data, error } = await query;
  if (error) {
    throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
  }
  return (data ?? []) as AvailabilityConflict[];
}

// ---------------------------------------------------------------------------
// list
// ---------------------------------------------------------------------------

export interface ListAppointmentsQuery {
  status?: "scheduled" | "confirmed" | "cancelled" | "completed" | "no_show";
  contact_id?: string;
  lead_id?: string;
  from?: string; // starts_at >= from
  to?: string; // starts_at <= to
  limit?: number;
  cursor?: string | null;
}

export interface ListAppointmentsResult {
  appointments: Array<Record<string, unknown>>;
  cursor: string | null;
  has_more: boolean;
}

interface AppointmentCursor {
  starts_at: string;
  id: string;
}
function encCursor(p: AppointmentCursor): string {
  return Buffer.from(JSON.stringify(p), "utf8").toString("base64url");
}
function decCursor(raw: string): AppointmentCursor | null {
  try {
    const p = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as AppointmentCursor;
    if (typeof p.id !== "string" || typeof p.starts_at !== "string") return null;
    return p;
  } catch {
    return null;
  }
}

export async function listAppointmentsHandler(
  supabase: SB,
  ctx: HandlerCtx,
  q: ListAppointmentsQuery,
): Promise<ListAppointmentsResult> {
  const limit = Math.min(Math.max(q.limit ?? 50, 1), 100);

  // organization_id é a PRIMEIRA cláusula — o client MCP é service-role e
  // bypassa RLS (anti-padrão 10 do CLAUDE.md; ver mesma nota em leads/_handler.ts).
  let query = supabase
    .from("appointments")
    .select(APPOINTMENT_COLS)
    .eq("organization_id", ctx.organization_id)
    .order("starts_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(limit + 1);

  if (q.status) query = query.eq("status", q.status);
  if (q.contact_id) query = query.eq("contact_id", q.contact_id);
  if (q.lead_id) query = query.eq("lead_id", q.lead_id);
  if (q.from) query = query.gte("starts_at", q.from);
  if (q.to) query = query.lte("starts_at", q.to);

  if (q.cursor) {
    const c = decCursor(q.cursor);
    if (!c) {
      throw new ApiError(400, "invalid_cursor", undefined, ctx.requestId, "Cursor inválido.");
    }
    query = query.or(`starts_at.gt.${c.starts_at},and(starts_at.eq.${c.starts_at},id.gt.${c.id})`);
  }

  const { data, error } = await query;
  if (error) {
    throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
  }
  const rows = (data ?? []) as Array<Record<string, unknown>>;
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const last = page[page.length - 1];
  const cursor =
    hasMore && last
      ? encCursor({ starts_at: String(last.starts_at), id: String(last.id) })
      : null;
  return { appointments: page, cursor, has_more: hasMore };
}

// ---------------------------------------------------------------------------
// get
// ---------------------------------------------------------------------------

export async function getAppointmentHandler(
  supabase: SB,
  ctx: HandlerCtx,
  appointmentId: string,
): Promise<Record<string, unknown>> {
  const { data, error } = await supabase
    .from("appointments")
    .select(APPOINTMENT_COLS)
    .eq("organization_id", ctx.organization_id)
    .eq("id", appointmentId)
    .maybeSingle();
  if (error) {
    throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
  }
  if (!data) {
    // 404, não 403 — não confirmar a existência de recurso alheio.
    throw new ApiError(404, "not_found", undefined, ctx.requestId, "Agendamento não encontrado.");
  }
  return data as Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// google sync helpers (best-effort, nunca derruba a request)
// ---------------------------------------------------------------------------

interface GoogleSyncOutcome {
  external_event_id: string | null;
  external_sync_status: "synced" | "pending" | "error";
  external_sync_error: string | null;
}

async function pushCreateToGoogle(
  organizationId: string,
  appointment: Record<string, unknown>,
): Promise<GoogleSyncOutcome> {
  const admin = createAdminClient();
  const tokenRes = await getValidAccessToken(admin, organizationId);
  if (!tokenRes.ok) {
    return { external_event_id: null, external_sync_status: "pending", external_sync_error: tokenRes.reason };
  }
  try {
    const client = new GoogleCalendarApiClient({ accessToken: tokenRes.accessToken });
    const attendeeEmail = null; // WhatsApp não fornece e-mail; nome/telefone ficam na description.
    const event = await client.insertEvent({
      summary: String(appointment.title),
      description: buildEventDescription(appointment),
      location: (appointment.location as string | null) ?? undefined,
      start: { dateTime: String(appointment.starts_at), timeZone: String(appointment.timezone) },
      end: { dateTime: String(appointment.ends_at), timeZone: String(appointment.timezone) },
      attendees: attendeeEmail ? [{ email: attendeeEmail }] : undefined,
    });
    return {
      external_event_id: event.id ?? null,
      external_sync_status: event.id ? "synced" : "error",
      external_sync_error: event.id ? null : "no_event_id_returned",
    };
  } catch (err) {
    const msg = err instanceof GoogleCalendarApiError ? `${err.code}: ${err.message}` : String((err as Error).message);
    return { external_event_id: null, external_sync_status: "pending", external_sync_error: msg };
  }
}

async function pushUpdateToGoogle(
  organizationId: string,
  externalEventId: string,
  appointment: Record<string, unknown>,
): Promise<GoogleSyncOutcome> {
  const admin = createAdminClient();
  const tokenRes = await getValidAccessToken(admin, organizationId);
  if (!tokenRes.ok) {
    return {
      external_event_id: externalEventId,
      external_sync_status: "pending",
      external_sync_error: tokenRes.reason,
    };
  }
  try {
    const client = new GoogleCalendarApiClient({ accessToken: tokenRes.accessToken });
    await client.updateEvent(externalEventId, {
      summary: String(appointment.title),
      description: buildEventDescription(appointment),
      location: (appointment.location as string | null) ?? undefined,
      start: { dateTime: String(appointment.starts_at), timeZone: String(appointment.timezone) },
      end: { dateTime: String(appointment.ends_at), timeZone: String(appointment.timezone) },
    });
    return { external_event_id: externalEventId, external_sync_status: "synced", external_sync_error: null };
  } catch (err) {
    const msg = err instanceof GoogleCalendarApiError ? `${err.code}: ${err.message}` : String((err as Error).message);
    return { external_event_id: externalEventId, external_sync_status: "pending", external_sync_error: msg };
  }
}

async function pushDeleteToGoogle(organizationId: string, externalEventId: string): Promise<void> {
  const admin = createAdminClient();
  const tokenRes = await getValidAccessToken(admin, organizationId);
  if (!tokenRes.ok) return; // best-effort — o cancelamento local já valeu.
  try {
    const client = new GoogleCalendarApiClient({ accessToken: tokenRes.accessToken });
    await client.deleteEvent(externalEventId);
  } catch {
    // best-effort — evento órfão no Google não bloqueia o cancelamento local;
    // fica visível como divergência no próximo sync periódico.
  }
}

function buildEventDescription(appointment: Record<string, unknown>): string {
  const parts: string[] = [];
  if (appointment.description) parts.push(String(appointment.description));
  if (appointment.attendee_name) parts.push(`Contato: ${appointment.attendee_name}`);
  if (appointment.attendee_phone) parts.push(`Telefone: ${appointment.attendee_phone}`);
  parts.push("— criado via DeskcommCRM");
  return parts.join("\n");
}

// ---------------------------------------------------------------------------
// create
// ---------------------------------------------------------------------------

export interface CreateAppointmentHandlerInput extends CreateAppointmentInput {
  force?: boolean;
}

export async function createAppointmentHandler(
  supabase: SB,
  ctx: HandlerCtx,
  input: CreateAppointmentHandlerInput,
): Promise<Record<string, unknown>> {
  if (!input.force) {
    const conflicts = await findAvailabilityConflicts(supabase, ctx, input.starts_at, input.ends_at);
    if (conflicts.length > 0) {
      throw new ApiError(
        409,
        "appointment_conflict",
        { conflicts },
        ctx.requestId,
        "Já existe um agendamento nesse horário.",
      );
    }
  }

  // FKs opcionais precisam existir NA MESMA org — sem isso um id vazado
  // vincularia o agendamento a um contato/lead de outro tenant.
  for (const [col, table] of [
    ["contact_id", "contacts"],
    ["lead_id", "crm_leads"],
    ["conversation_id", "conversations"],
  ] as const) {
    const val = input[col];
    if (!val) continue;
    const { data: row, error } = await supabase
      .from(table)
      .select("id, organization_id")
      .eq("id", val)
      .maybeSingle();
    if (error) throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
    if (!row || row.organization_id !== ctx.organization_id) {
      throw new ApiError(422, "validation_failed", undefined, ctx.requestId, `${col} não encontrado nesta organização.`);
    }
  }

  const createdVia = ctx.actor.type === "ai_agent" ? "whatsapp_agent" : "manual";

  const { data: appointment, error: insErr } = await supabase
    .from("appointments")
    .insert({
      organization_id: ctx.organization_id,
      title: input.title,
      description: input.description ?? null,
      contact_id: input.contact_id ?? null,
      lead_id: input.lead_id ?? null,
      conversation_id: input.conversation_id ?? null,
      starts_at: input.starts_at,
      ends_at: input.ends_at,
      timezone: input.timezone,
      location: input.location ?? null,
      attendee_name: input.attendee_name ?? null,
      attendee_phone: input.attendee_phone ?? null,
      custom_fields: input.custom_fields ?? {},
      status: "scheduled",
      created_via: createdVia,
      created_by_user_id: ctx.actor.type === "user" ? ctx.actor.id : null,
      external_provider: "google_calendar",
      external_sync_status: "pending",
    })
    .select(APPOINTMENT_COLS)
    .single();

  if (insErr || !appointment) {
    throw new ApiError(500, "internal_error", undefined, ctx.requestId, insErr?.message ?? "Falha ao criar agendamento.");
  }

  const row = appointment as Record<string, unknown>;

  const sync = await pushCreateToGoogle(ctx.organization_id, row);
  const { data: synced } = await supabase
    .from("appointments")
    .update({
      external_event_id: sync.external_event_id,
      external_sync_status: sync.external_sync_status,
      external_sync_error: sync.external_sync_error,
      external_updated_at: sync.external_sync_status === "synced" ? new Date().toISOString() : null,
    })
    .eq("id", row.id)
    .select(APPOINTMENT_COLS)
    .single();

  const finalRow = (synced as Record<string, unknown>) ?? row;

  await emitAppointmentEvent(supabase, ctx, "appointment.created", finalRow);

  const a = actorAuditPayload(ctx.actor);
  await audit({
    action: "appointment.created",
    actorUserId: a.actorUserId,
    organizationId: ctx.organization_id,
    resourceType: "appointment",
    resourceId: String(finalRow.id),
    requestId: ctx.requestId,
    metadata: {
      ...a.metadataActor,
      title: finalRow.title,
      starts_at: finalRow.starts_at,
      created_via: createdVia,
      external_sync_status: finalRow.external_sync_status,
    },
  });

  return finalRow;
}

// ---------------------------------------------------------------------------
// update
// ---------------------------------------------------------------------------

export async function updateAppointmentHandler(
  supabase: SB,
  ctx: HandlerCtx,
  appointmentId: string,
  input: UpdateAppointmentInput,
): Promise<Record<string, unknown>> {
  const existing = await getAppointmentHandler(supabase, ctx, appointmentId);

  if (existing.status === "cancelled") {
    throw new ApiError(409, "appointment_cancelled", undefined, ctx.requestId, "Agendamento já está cancelado.");
  }

  const nextStartsAt = input.starts_at ?? String(existing.starts_at);
  const nextEndsAt = input.ends_at ?? String(existing.ends_at);
  if (input.starts_at || input.ends_at) {
    const conflicts = await findAvailabilityConflicts(supabase, ctx, nextStartsAt, nextEndsAt, appointmentId);
    if (conflicts.length > 0) {
      throw new ApiError(409, "appointment_conflict", { conflicts }, ctx.requestId, "Já existe um agendamento nesse horário.");
    }
  }

  const patch: Record<string, unknown> = {};
  for (const key of [
    "title",
    "description",
    "contact_id",
    "lead_id",
    "conversation_id",
    "starts_at",
    "ends_at",
    "timezone",
    "location",
    "attendee_name",
    "attendee_phone",
    "status",
    "custom_fields",
  ] as const) {
    if (input[key] !== undefined) patch[key] = input[key];
  }

  if (Object.keys(patch).length === 0) return existing;

  const { data: updated, error: updErr } = await supabase
    .from("appointments")
    .update(patch)
    .eq("id", appointmentId)
    .eq("organization_id", ctx.organization_id)
    .select(APPOINTMENT_COLS)
    .single();

  if (updErr || !updated) {
    throw new ApiError(500, "internal_error", undefined, ctx.requestId, updErr?.message ?? "Falha ao atualizar agendamento.");
  }

  let row = updated as Record<string, unknown>;

  if (row.external_event_id) {
    const sync = await pushUpdateToGoogle(ctx.organization_id, String(row.external_event_id), row);
    const { data: synced } = await supabase
      .from("appointments")
      .update({
        external_sync_status: sync.external_sync_status,
        external_sync_error: sync.external_sync_error,
        external_updated_at: sync.external_sync_status === "synced" ? new Date().toISOString() : row.external_updated_at,
      })
      .eq("id", row.id)
      .select(APPOINTMENT_COLS)
      .single();
    if (synced) row = synced as Record<string, unknown>;
  }

  await emitAppointmentEvent(supabase, ctx, "appointment.updated", row);

  const a = actorAuditPayload(ctx.actor);
  await audit({
    action: "appointment.updated",
    actorUserId: a.actorUserId,
    organizationId: ctx.organization_id,
    resourceType: "appointment",
    resourceId: appointmentId,
    requestId: ctx.requestId,
    metadata: { ...a.metadataActor, patch: Object.keys(patch) },
  });

  return row;
}

// ---------------------------------------------------------------------------
// cancel
// ---------------------------------------------------------------------------

export async function cancelAppointmentHandler(
  supabase: SB,
  ctx: HandlerCtx,
  appointmentId: string,
  reason: string | null | undefined,
): Promise<Record<string, unknown>> {
  const existing = await getAppointmentHandler(supabase, ctx, appointmentId);
  if (existing.status === "cancelled") return existing;

  const { data: updated, error: updErr } = await supabase
    .from("appointments")
    .update({
      status: "cancelled",
      cancelled_at: new Date().toISOString(),
      cancelled_reason: reason ?? null,
    })
    .eq("id", appointmentId)
    .eq("organization_id", ctx.organization_id)
    .select(APPOINTMENT_COLS)
    .single();

  if (updErr || !updated) {
    throw new ApiError(500, "internal_error", undefined, ctx.requestId, updErr?.message ?? "Falha ao cancelar agendamento.");
  }

  const row = updated as Record<string, unknown>;

  if (row.external_event_id) {
    await pushDeleteToGoogle(ctx.organization_id, String(row.external_event_id));
  }

  await emitAppointmentEvent(supabase, ctx, "appointment.cancelled", row);

  const a = actorAuditPayload(ctx.actor);
  await audit({
    action: "appointment.cancelled",
    actorUserId: a.actorUserId,
    organizationId: ctx.organization_id,
    resourceType: "appointment",
    resourceId: appointmentId,
    requestId: ctx.requestId,
    metadata: { ...a.metadataActor, reason: reason ?? null },
  });

  return row;
}
