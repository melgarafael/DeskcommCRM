import { z } from "zod";

// ═══════════════════════════════════════════════════════════════════════════
// Enums
// ═══════════════════════════════════════════════════════════════════════════

export const ACTIVITY_TYPES = [
  "email",
  "phone_call",
  "whatsapp",
  "linkedin_connection",
  "linkedin_message",
  "instagram",
  "social_point",
  "research",
] as const;
export type CadenceActivityType = (typeof ACTIVITY_TYPES)[number];

export const AUTOMATIC_ACTIVITY_TYPES = new Set<CadenceActivityType>([
  "email",
  "whatsapp",
]);

export const CADENCE_TYPES = ["inbound", "outbound"] as const;
export type CadenceType = (typeof CADENCE_TYPES)[number];

export const CADENCE_PRIORITIES = ["alta", "media", "baixa"] as const;
export type CadencePriority = (typeof CADENCE_PRIORITIES)[number];

export const CADENCE_STATUSES = ["ativa", "pausada", "arquivada"] as const;
export type CadenceStatus = (typeof CADENCE_STATUSES)[number];

export const ENROLLMENT_STATUSES = [
  "waiting_start",
  "in_progress",
  "finished",
  "won",
  "lost",
  "paused",
] as const;
export type EnrollmentStatus = (typeof ENROLLMENT_STATUSES)[number];

export const ACTIVITY_STATUSES = [
  "pending",
  "done",
  "skipped",
  "overdue",
  "failed",
  "sending",
] as const;
export type ActivityStatus = (typeof ACTIVITY_STATUSES)[number];

// ═══════════════════════════════════════════════════════════════════════════
// Zod Schemas
// ═══════════════════════════════════════════════════════════════════════════

export const activityTypeSchema = z.enum(ACTIVITY_TYPES);
export const cadenceTypeSchema = z.enum(CADENCE_TYPES);
export const cadencePrioritySchema = z.enum(CADENCE_PRIORITIES);
export const cadenceStatusSchema = z.enum(CADENCE_STATUSES);
export const enrollmentStatusSchema = z.enum(ENROLLMENT_STATUSES);
export const activityStatusSchema = z.enum(ACTIVITY_STATUSES);

// --- Activity Template ---

export const createTemplateSchema = z.object({
  name: z.string().min(1).max(200),
  activity_type: activityTypeSchema,
  category: z.string().max(100).nullable().optional(),
  subject: z.string().max(500).nullable().optional(),
  body: z.string().max(50_000).default(""),
  instructions: z.string().max(50_000).nullable().optional(),
  is_default: z.boolean().default(false),
});
export type CreateTemplateInput = z.infer<typeof createTemplateSchema>;

export const updateTemplateSchema = createTemplateSchema.partial();
export type UpdateTemplateInput = z.infer<typeof updateTemplateSchema>;

// --- Cadence ---

export const createCadenceSchema = z.object({
  name: z.string().min(1).max(200),
  type: cadenceTypeSchema.default("outbound"),
  priority: cadencePrioritySchema.default("media"),
  is_automatic: z.boolean().default(false),
  description: z.string().max(2000).nullable().optional(),
});
export type CreateCadenceInput = z.infer<typeof createCadenceSchema>;

export const updateCadenceSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  type: cadenceTypeSchema.optional(),
  priority: cadencePrioritySchema.optional(),
  status: cadenceStatusSchema.optional(),
  is_automatic: z.boolean().optional(),
  description: z.string().max(2000).nullable().optional(),
});
export type UpdateCadenceInput = z.infer<typeof updateCadenceSchema>;

// --- Cadence Step ---

export const createStepSchema = z.object({
  day_number: z.number().int().min(1).max(365),
  step_order: z.number().int().min(1).max(20).default(1),
  activity_type: activityTypeSchema,
  template_id: z.string().uuid().nullable().optional(),
  is_automatic: z.boolean().optional(),
  send_at_time: z
    .string()
    .regex(/^\d{2}:\d{2}$/, "Formato HH:MM")
    .nullable()
    .optional(),
  delay_minutes: z.number().int().min(0).max(1440).default(0),
});
export type CreateStepInput = z.infer<typeof createStepSchema>;

export const updateStepSchema = createStepSchema.partial();
export type UpdateStepInput = z.infer<typeof updateStepSchema>;

// --- Enrollment ---

export const enrollLeadSchema = z.object({
  lead_id: z.string().uuid(),
  contact_id: z.string().uuid().nullable().optional(),
  assigned_to: z.string().uuid().nullable().optional(),
  start_date: z.string().datetime().optional(),
});
export type EnrollLeadInput = z.infer<typeof enrollLeadSchema>;

export const bulkEnrollSchema = z.object({
  lead_ids: z.array(z.string().uuid()).min(1).max(200),
  assigned_to: z.string().uuid().nullable().optional(),
  start_date: z.string().datetime().optional(),
});
export type BulkEnrollInput = z.infer<typeof bulkEnrollSchema>;

// --- Activity Execution ---

export const executeActivitySchema = z.object({
  action: z.enum(["done", "skip", "reschedule"]),
  result: z.record(z.string(), z.unknown()).optional(),
  reschedule_to: z.string().datetime().optional(),
  notes: z.string().max(5000).optional(),
});
export type ExecuteActivityInput = z.infer<typeof executeActivitySchema>;

// --- Finish Enrollment ---

export const finishEnrollmentSchema = z.object({
  outcome: z.enum(["won", "lost", "finished"]),
  loss_reason: z.string().max(500).optional(),
});
export type FinishEnrollmentInput = z.infer<typeof finishEnrollmentSchema>;

// ═══════════════════════════════════════════════════════════════════════════
// Row types (refletem as tabelas do banco)
// ═══════════════════════════════════════════════════════════════════════════

export interface ActivityTemplateRow {
  id: string;
  organization_id: string;
  name: string;
  activity_type: CadenceActivityType;
  category: string | null;
  subject: string | null;
  body: string;
  instructions: string | null;
  is_default: boolean;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface CadenceRow {
  id: string;
  organization_id: string;
  name: string;
  type: CadenceType;
  priority: CadencePriority;
  status: CadenceStatus;
  is_automatic: boolean;
  description: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface CadenceStepRow {
  id: string;
  cadence_id: string;
  day_number: number;
  step_order: number;
  activity_type: CadenceActivityType;
  template_id: string | null;
  is_automatic: boolean;
  send_at_time: string | null;
  delay_minutes: number;
  created_at: string;
}

export interface CadenceEnrollmentRow {
  id: string;
  organization_id: string;
  cadence_id: string;
  lead_id: string;
  contact_id: string | null;
  enrolled_by: string | null;
  enrolled_at: string;
  status: EnrollmentStatus;
  current_step_id: string | null;
  next_activity_at: string | null;
  finished_at: string | null;
  loss_reason: string | null;
  completed_steps: number;
  total_steps: number;
  created_at: string;
  updated_at: string;
}

export interface CadenceActivityRow {
  id: string;
  enrollment_id: string;
  step_id: string;
  lead_id: string;
  contact_id: string | null;
  organization_id: string;
  assigned_to: string | null;
  status: ActivityStatus;
  is_automatic: boolean;
  scheduled_for: string;
  executed_at: string | null;
  failed_at: string | null;
  failure_reason: string | null;
  retry_count: number;
  result: Record<string, unknown> | null;
  created_at: string;
}

// ═══════════════════════════════════════════════════════════════════════════
// Template variables
// ═══════════════════════════════════════════════════════════════════════════

export const TEMPLATE_VARIABLES = [
  "primeiro_nome",
  "nome_completo",
  "empresa",
  "cargo",
  "email",
  "telefone",
  "cidade",
  "estado",
  "site",
  "vendedor",
  "pipeline",
  "estagio",
] as const;
export type TemplateVariable = (typeof TEMPLATE_VARIABLES)[number];

export interface TemplateContext {
  primeiro_nome: string;
  nome_completo: string;
  empresa: string;
  cargo: string;
  email: string;
  telefone: string;
  cidade: string;
  estado: string;
  site: string;
  vendedor: string;
  pipeline: string;
  estagio: string;
}
