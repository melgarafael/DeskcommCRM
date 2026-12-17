/**
 * LGPD data-layer helpers.
 *
 * All admin-client queries include a programmatic `organization_id` filter —
 * the service role bypasses RLS, so we enforce tenancy here (CLAUDE.md §Multi-tenancy).
 */

import { createAdminClient } from "@/lib/supabase/admin";
import { perfilDaOrganizacao } from "@/lib/legal/perfil-do-pais";
import { computeDueAt } from "./sla";
import type { LgpdRequest, LgpdRequestType, LgpdScope } from "./types";

// ---------------------------------------------------------------------------
// createLgpdRequest
// ---------------------------------------------------------------------------

export interface CreateLgpdRequestInput {
  organizationId: string;
  requestType: LgpdRequestType;
  source: "nuvemshop" | "admin_panel" | "api";
  contactId?: string | null;
  externalCustomerId?: string | null;
  receivedAt: Date;
  /** Number of BR business days for SLA (e.g. 15 for redact, 7 for data export). */
  slaDays: number;
  /** Extra context to store in request_payload. */
  payload?: Record<string, unknown>;
  /** Whether this is a high-priority emergency request (drives early SLA alarms). Default false. */
  emergency?: boolean;
  /** Scope of the request: contact-level or tenant-level. Default 'contact'. */
  scope?: LgpdScope;
}

export async function createLgpdRequest(
  input: CreateLgpdRequestInput,
): Promise<{ id: string; due_at: string }> {
  const admin = createAdminClient();

  // O prazo é contado no calendário ÚTIL do PAÍS da organização (issue #1033):
  // citar a lei de um país e contar o prazo pelo feriado de outro produz um
  // documento que afirma uma data que o sistema não cumpre — é exatamente o
  // par que a issue manda andar junto. `computeDueAt` já aceitava o conjunto de
  // feriados por parâmetro; o que faltava era quem o resolvesse.
  const perfil = await perfilDaOrganizacao(admin, input.organizationId);
  const dueAt = computeDueAt(input.receivedAt, input.slaDays, new Set(perfil.calendario.feriados));

  const { data, error } = await admin
    .from("lgpd_requests")
    .insert({
      organization_id: input.organizationId,
      request_type: input.requestType,
      source: input.source,
      contact_id: input.contactId ?? null,
      external_customer_id: input.externalCustomerId ?? null,
      received_at: input.receivedAt.toISOString(),
      due_at: dueAt.toISOString(),
      status: "received",
      request_payload: input.payload ?? {},
      emergency: input.emergency ?? false,
      scope: input.scope ?? "contact",
    })
    .select("id, due_at")
    .single();

  if (error) {
    throw new Error(`[lgpd-repository] createLgpdRequest failed: ${error.message}`);
  }

  return { id: data.id, due_at: data.due_at };
}

// ---------------------------------------------------------------------------
// webhookNuvemshopJaRecebido
// ---------------------------------------------------------------------------

/**
 * Procura a linha já gravada em `webhook_events_log` para a mesma entrega de
 * webhook da Nuvemshop. A chave é a mesma do índice único parcial
 * `uniq_webhook_events_log_nuvemshop` (organization_id, provider, event_type,
 * external_id) e existe para as rotas LGPD responderem `idempotent` ANTES de
 * criar outro pedido — o índice fecha a corrida; a consulta evita a duplicata
 * em série.
 */
export async function webhookNuvemshopJaRecebido(
  organizationId: string,
  eventType: string,
  externalId: string,
): Promise<{ id: string } | null> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("webhook_events_log")
    .select("id")
    .eq("organization_id", organizationId)
    .eq("provider", "nuvemshop")
    .eq("event_type", eventType)
    .eq("external_id", externalId)
    .maybeSingle();

  if (error) {
    throw new Error(`[lgpd-repository] webhookNuvemshopJaRecebido failed: ${error.message}`);
  }

  return data ? { id: data.id } : null;
}

// ---------------------------------------------------------------------------
// findLgpdRequest
// ---------------------------------------------------------------------------

export async function findLgpdRequest(
  organizationId: string,
  id: string,
): Promise<LgpdRequest | null> {
  const admin = createAdminClient();

  const { data, error } = await admin
    .from("lgpd_requests")
    .select("*")
    .eq("organization_id", organizationId) // programmatic tenant filter
    .eq("id", id)
    .maybeSingle();

  if (error) {
    throw new Error(`[lgpd-repository] findLgpdRequest failed: ${error.message}`);
  }

  return (data as LgpdRequest | null) ?? null;
}

// ---------------------------------------------------------------------------
// findContactByExternalId
// ---------------------------------------------------------------------------

/**
 * Telefone em E.164 (`+5511999998888`) a partir do que a loja manda.
 *
 * O `contacts.phone_number` canônico é E.164; a Nuvemshop manda o telefone do
 * cliente ora com espaços e parênteses ("+55 (11) 99999-8888"), ora só dígitos.
 * Comparar a string crua erraria os três formatos.
 */
export function telefoneE164(bruto: string | null | undefined): string | null {
  if (!bruto) return null;
  const digitos = bruto.replace(/\D/g, "");
  if (digitos.length < 10 || digitos.length > 15) return null;
  return `+${digitos}`;
}

/**
 * Find an internal contact by Nuvemshop customer ID stored in source_metadata.
 *
 * Nuvemshop contacts are synced with source='nuvemshop' and their customer ID
 * is stored in `source_metadata->>'nuvemshop_customer_id'`. If that lookup
 * yields nothing (contact never imported), we fall back to email and then to
 * phone, both from the order's customer block.
 *
 * `externalCustomerId` pode ser nulo (pedido sem cliente na loja): nesse caso
 * as buscas por e-mail/telefone continuam valendo.
 *
 * O filtro de `organization_id` é programático em TODAS as consultas: a
 * service role ignora a RLS, e casar identidade entre organizações vazaria
 * dado de um cliente para outro. Nunca cria contato — só devolve o que existe.
 *
 * L-03: returning null is valid — request is still logged.
 */
export async function findContactByExternalId(
  organizationId: string,
  externalCustomerId: string | null,
  fallbackEmail?: string | null,
  fallbackPhone?: string | null,
): Promise<{ id: string } | null> {
  const admin = createAdminClient();

  // Primary: match by Nuvemshop customer ID stored in source_metadata
  if (externalCustomerId) {
    const { data: bySourceMeta, error: err1 } = await admin
      .from("contacts")
      .select("id")
      .eq("organization_id", organizationId) // programmatic tenant filter
      .eq("source", "nuvemshop")
      .eq("source_metadata->>nuvemshop_customer_id", externalCustomerId)
      .maybeSingle();

    if (err1) {
      console.warn(
        `[lgpd-customer-redact] findContactByExternalId (source_metadata) error: ${err1.message}`,
      );
    }

    if (bySourceMeta) return { id: bySourceMeta.id };
  }

  // Fallback: match by normalized email if provided
  if (fallbackEmail) {
    const normalizedEmail = fallbackEmail.trim().toLowerCase();
    const { data: byEmail, error: err2 } = await admin
      .from("contacts")
      .select("id")
      .eq("organization_id", organizationId) // programmatic tenant filter
      .eq("email_normalized", normalizedEmail)
      .maybeSingle();

    if (err2) {
      console.warn(
        `[lgpd-customer-redact] findContactByExternalId (email fallback) error: ${err2.message}`,
      );
    }

    if (byEmail) return { id: byEmail.id };
  }

  // Fallback: phone in E.164, nas duas colunas de telefone do contato.
  const telefone = telefoneE164(fallbackPhone);
  if (telefone) {
    for (const coluna of ["phone_number", "phone_whatsapp"] as const) {
      const { data: byPhone, error: err3 } = await admin
        .from("contacts")
        .select("id")
        .eq("organization_id", organizationId) // programmatic tenant filter
        .eq(coluna, telefone)
        .maybeSingle();

      if (err3) {
        console.warn(
          `[lgpd-customer-redact] findContactByExternalId (${coluna} fallback) error: ${err3.message}`,
        );
      }

      if (byPhone) return { id: byPhone.id };
    }
  }

  return null;
}
