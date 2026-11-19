/**
 * MCP tools sobre /api/v1/appointments — agendamento (Google Calendar).
 *
 *  Read:
 *   - crm_list_appointments
 *   - crm_get_appointment
 *   - crm_check_appointment_availability
 *  Write:
 *   - crm_create_appointment
 *   - crm_reschedule_appointment
 *   - crm_cancel_appointment
 *
 * Modelo: UM calendário por organização. `_handler.ts` grava sempre na
 * réplica local primeiro e tenta empurrar pro Google em seguida — o agente
 * nunca fica bloqueado pela disponibilidade da API do Google.
 */
import { z } from "zod";

import {
  listAppointmentsHandler,
  getAppointmentHandler,
  createAppointmentHandler,
  updateAppointmentHandler,
  cancelAppointmentHandler,
  findAvailabilityConflicts,
} from "@/app/api/v1/appointments/_handler";
import type { McpToolDefinition } from "../types";

// ---------------------------------------------------------------------------
// list
// ---------------------------------------------------------------------------

const listInputShape = {
  status: z.enum(["scheduled", "confirmed", "cancelled", "completed", "no_show"]).optional(),
  contact_id: z.string().uuid().optional(),
  lead_id: z.string().uuid().optional(),
  from: z.string().optional().describe("Timestamp ISO — starts_at >= from."),
  to: z.string().optional().describe("Timestamp ISO — starts_at <= to."),
  limit: z.number().int().min(1).max(100).default(20),
  cursor: z.string().optional(),
};

export const crmListAppointments: McpToolDefinition<typeof listInputShape> = {
  name: "crm_list_appointments",
  description:
    "Lista os agendamentos da organização (calendário único), filtrando por status, contato, lead e período. Cursor base64 para paginação.",
  inputSchema: listInputShape,
  category: "read",
  requiresRole: "agent",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    const result = await listAppointmentsHandler(
      ctx.supabase,
      { organization_id: ctx.organizationId, actor: ctx.actor, requestId: ctx.requestId },
      {
        status: input.status,
        contact_id: input.contact_id,
        lead_id: input.lead_id,
        from: input.from,
        to: input.to,
        limit: input.limit,
        cursor: input.cursor,
      },
    );
    return result;
  },
};

// ---------------------------------------------------------------------------
// get
// ---------------------------------------------------------------------------

const getInputShape = {
  appointment_id: z.string().uuid(),
};

export const crmGetAppointment: McpToolDefinition<typeof getInputShape> = {
  name: "crm_get_appointment",
  description: "Retorna um agendamento pelo UUID: horário, participante, status e situação da sincronização com o Google Calendar.",
  inputSchema: getInputShape,
  category: "read",
  requiresRole: "agent",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    const appointment = await getAppointmentHandler(
      ctx.supabase,
      { organization_id: ctx.organizationId, actor: ctx.actor, requestId: ctx.requestId },
      input.appointment_id,
    );
    return { appointment };
  },
};

// ---------------------------------------------------------------------------
// check availability
// ---------------------------------------------------------------------------

const checkInputShape = {
  starts_at: z.string().min(10).describe("Timestamp ISO do início proposto."),
  ends_at: z.string().min(10).describe("Timestamp ISO do fim proposto."),
};

export const crmCheckAppointmentAvailability: McpToolDefinition<typeof checkInputShape> = {
  name: "crm_check_appointment_availability",
  description:
    "Verifica se um horário está livre no calendário único da organização ANTES de propor esse horário ao cliente. Retorna available=false e os conflitos quando o horário já está ocupado.",
  inputSchema: checkInputShape,
  category: "read",
  requiresRole: "agent",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    const conflicts = await findAvailabilityConflicts(
      ctx.supabase,
      { organization_id: ctx.organizationId, actor: ctx.actor, requestId: ctx.requestId },
      input.starts_at,
      input.ends_at,
    );
    return { available: conflicts.length === 0, conflicts };
  },
};

// ---------------------------------------------------------------------------
// create
// ---------------------------------------------------------------------------

const createInputShape = {
  title: z.string().min(2).max(200),
  description: z.string().max(2000).optional(),
  contact_id: z.string().uuid().optional(),
  lead_id: z.string().uuid().optional(),
  conversation_id: z.string().uuid().optional(),
  starts_at: z.string().min(10).describe("Timestamp ISO de início."),
  ends_at: z.string().min(10).describe("Timestamp ISO de fim."),
  timezone: z.string().min(1).max(64).default("America/Sao_Paulo"),
  location: z.string().max(500).optional(),
  attendee_name: z.string().max(200).optional(),
  attendee_phone: z.string().max(30).optional(),
};

export const crmCreateAppointment: McpToolDefinition<typeof createInputShape> = {
  name: "crm_create_appointment",
  description:
    "Cria um agendamento no calendário único da organização e tenta sincronizar com o Google Calendar. Use crm_check_appointment_availability antes para não propor um horário ocupado — a criação recusa (409) se o horário já estiver ocupado.",
  inputSchema: createInputShape,
  category: "write",
  requiresRole: "agent",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const appointment = await createAppointmentHandler(
      ctx.supabase,
      { organization_id: ctx.organizationId, actor: ctx.actor, requestId: ctx.requestId },
      {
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
        custom_fields: {},
      },
    );
    return { appointment };
  },
};

// ---------------------------------------------------------------------------
// reschedule
// ---------------------------------------------------------------------------

const rescheduleInputShape = {
  appointment_id: z.string().uuid(),
  starts_at: z.string().min(10).describe("Novo timestamp ISO de início."),
  ends_at: z.string().min(10).describe("Novo timestamp ISO de fim."),
};

export const crmRescheduleAppointment: McpToolDefinition<typeof rescheduleInputShape> = {
  name: "crm_reschedule_appointment",
  description:
    "Muda o horário de um agendamento existente e propaga para o Google Calendar. Recusa (409) se o novo horário colidir com outro agendamento.",
  inputSchema: rescheduleInputShape,
  category: "write",
  requiresRole: "agent",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const appointment = await updateAppointmentHandler(
      ctx.supabase,
      { organization_id: ctx.organizationId, actor: ctx.actor, requestId: ctx.requestId },
      input.appointment_id,
      { starts_at: input.starts_at, ends_at: input.ends_at },
    );
    return { appointment };
  },
};

// ---------------------------------------------------------------------------
// cancel
// ---------------------------------------------------------------------------

const cancelInputShape = {
  appointment_id: z.string().uuid(),
  reason: z.string().max(500).optional(),
};

export const crmCancelAppointment: McpToolDefinition<typeof cancelInputShape> = {
  name: "crm_cancel_appointment",
  description: "Cancela um agendamento e remove o evento correspondente do Google Calendar (best-effort).",
  inputSchema: cancelInputShape,
  category: "write",
  requiresRole: "agent",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const appointment = await cancelAppointmentHandler(
      ctx.supabase,
      { organization_id: ctx.organizationId, actor: ctx.actor, requestId: ctx.requestId },
      input.appointment_id,
      input.reason,
    );
    return { appointment };
  },
};
