/**
 * Zod schemas for `/api/v1/appointments/*` — agendamento (Google Calendar).
 *
 * Contracts:
 *  - createAppointmentSchema → POST /api/v1/appointments
 *  - updateAppointmentSchema → PATCH /api/v1/appointments/[id]
 *  - cancelAppointmentSchema → POST /api/v1/appointments/[id]/cancel
 */
import { z } from "zod";

/**
 * Accept either ISO 8601 or Postgres-style timestamptz — mesmo padrão de
 * `lib/schemas/leads.ts` (Supabase retorna o segundo, o cliente repassa).
 */
const flexibleTimestamp = z
  .string()
  .min(10)
  .refine((s) => !Number.isNaN(Date.parse(s)), "deve ser um timestamp válido");

export const createAppointmentSchema = z
  .object({
    title: z.string().min(2).max(200),
    description: z.string().max(2000).nullable().optional(),
    contact_id: z.string().uuid().nullable().optional(),
    lead_id: z.string().uuid().nullable().optional(),
    conversation_id: z.string().uuid().nullable().optional(),
    starts_at: flexibleTimestamp,
    ends_at: flexibleTimestamp,
    timezone: z.string().min(1).max(64).default("America/Sao_Paulo"),
    location: z.string().max(500).nullable().optional(),
    attendee_name: z.string().max(200).nullable().optional(),
    attendee_phone: z.string().max(30).nullable().optional(),
    custom_fields: z.record(z.unknown()).default({}),
  })
  .refine((v) => Date.parse(v.ends_at) > Date.parse(v.starts_at), {
    message: "ends_at deve ser depois de starts_at",
    path: ["ends_at"],
  });
export type CreateAppointmentInput = z.infer<typeof createAppointmentSchema>;

export const updateAppointmentSchema = z
  .object({
    title: z.string().min(2).max(200).optional(),
    description: z.string().max(2000).nullable().optional(),
    contact_id: z.string().uuid().nullable().optional(),
    lead_id: z.string().uuid().nullable().optional(),
    conversation_id: z.string().uuid().nullable().optional(),
    starts_at: flexibleTimestamp.optional(),
    ends_at: flexibleTimestamp.optional(),
    timezone: z.string().min(1).max(64).optional(),
    location: z.string().max(500).nullable().optional(),
    attendee_name: z.string().max(200).nullable().optional(),
    attendee_phone: z.string().max(30).nullable().optional(),
    status: z.enum(["scheduled", "confirmed", "completed", "no_show"]).optional(),
    custom_fields: z.record(z.unknown()).optional(),
  })
  .refine((v) => !v.starts_at || !v.ends_at || Date.parse(v.ends_at) > Date.parse(v.starts_at), {
    message: "ends_at deve ser depois de starts_at",
    path: ["ends_at"],
  });
export type UpdateAppointmentInput = z.infer<typeof updateAppointmentSchema>;

export const cancelAppointmentSchema = z.object({
  reason: z.string().max(500).nullable().optional(),
});
export type CancelAppointmentInput = z.infer<typeof cancelAppointmentSchema>;
