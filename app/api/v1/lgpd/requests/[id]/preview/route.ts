/**
 * GET /api/v1/lgpd/requests/[id]/preview
 *
 * Dry-run preview: returns COUNTS + SAMPLE (10 rows per category) of the data
 * that would be exported or redacted for this request.
 *
 * PII masking: email a***@domain, phone (**) ****-last4, CPF NEVER returned.
 * Does NOT write to DB.
 *
 * Auth: cookie session, role >= admin.
 */
import { randomUUID } from "node:crypto";
import { valorDaInstalacao } from "@/lib/instalacao/config";
import type { NextRequest } from "next/server";

import { ok, fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { createAdminClient } from "@/lib/supabase/admin";
import { collectExportData } from "@/lib/lgpd/export-collector";
import { maskEmail, maskPhone } from "@/lib/lgpd/mask";
import { traduzir } from "@/lib/i18n/dicionario";

export const dynamic = "force-dynamic";

const SAMPLE_LIMIT = 10;

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const requestId = randomUUID();

  const authz = await requireRole("admin", {
    requestId,
    resource: "lgpd_requests",
    allowPlatformAdmin: "leitura",
    permiteOrgSuspensa: true,
  });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const { org: activeOrg } = authz;

  const { id } = await params;
  const orgId = activeOrg.orgId;
  const admin = createAdminClient();

  // Fetch lgpd_request to get contact_id and external_customer_id
  const { data: request, error: reqErr } = await admin
    .from("lgpd_requests")
    .select("id, contact_id, external_customer_id, request_type")
    .eq("organization_id", orgId)
    .eq("id", id)
    .maybeSingle();

  if (reqErr) {
    return fail("internal_error", reqErr.message, 500, { requestId });
  }
  if (!request) {
    return fail("not_found", t("Solicitação não encontrada."), 404, { requestId });
  }

  // collectExportData — read-only, never writes
  const payload = await collectExportData({
      // O piso do encarregado é resolvido AQUI e injetado: o coletor de LGPD
      // não consulta configuração, para a coleta sem identificador continuar
      // visitando só `organizations` (tests/invariants/agenda-meet-export).
      dpoDaInstalacao: (await valorDaInstalacao("LGPD_DPO_EMAIL")).valor?.trim() || null,
    organizationId: orgId,
    requestId: id,
    contactId: request.contact_id,
    externalCustomerId: request.external_customer_id,
  });

  // Build counts per category
  const counts = {
    conversations: payload.conversations.length,
    messages_total: payload.messages_count_total,
    leads: payload.leads.length,
    orders: payload.orders.length,
    activities: payload.activities.length,
    audit_entries: payload.audit_log_extract.length,
    consents: payload.consents.length,
  };

  // Build masked samples (10 rows per category, CPF never returned)
  const contact_masked = payload.contact
    ? {
        id: payload.contact.id,
        name: payload.contact.name,
        display_name: payload.contact.display_name,
        address_book_name: payload.contact.address_book_name,
        email: maskEmail(payload.contact.email),
        phone_number: maskPhone(payload.contact.phone_number),
        // cpf_present tells whether it exists — CPF value itself NEVER exposed
        cpf_present: payload.contact.cpf_present,
        birthdate: payload.contact.birthdate,
        is_blocked: payload.contact.is_blocked,
        is_anonymized: payload.contact.is_anonymized,
        tags: payload.contact.tags,
        source: payload.contact.source,
        created_at: payload.contact.created_at,
        last_activity_at: payload.contact.last_activity_at,
      }
    : null;

  const sample = {
    conversations: payload.conversations.slice(0, SAMPLE_LIMIT),
    messages_recent: payload.messages_recent.slice(0, SAMPLE_LIMIT).map((m) => ({
      ...m,
      // Mask message body if it contains likely PII patterns — keep structural info
      body: m.body ? "[masked]" : null,
      // A transcrição/OCR da mídia é o mesmo conteúdo do titular em outra forma:
      // mascara pela mesma régua do `body`, senão o spread acima a entrega crua.
      media_derived_text: m.media_derived_text ? "[masked]" : null,
    })),
    // Lista do que sai, como a do contato acima: os campos personalizados do
    // negócio ficam fora, porque é ali que a equipe guarda CPF e NIF (#6578).
    leads: payload.leads.slice(0, SAMPLE_LIMIT).map((l) => ({
      id: l.id,
      pipeline_id: l.pipeline_id,
      stage_id: l.stage_id,
      title: l.title,
      status: l.status,
      value_cents: l.value_cents,
      currency: l.currency,
      created_at: l.created_at,
    })),
    orders: payload.orders.slice(0, SAMPLE_LIMIT),
    activities: payload.activities.slice(0, SAMPLE_LIMIT),
    audit_entries: payload.audit_log_extract.slice(0, SAMPLE_LIMIT),
    consents: payload.consents,
  };

  return ok(
    {
      request_id: id,
      request_type: request.request_type,
      no_local_footprint: payload.no_local_footprint,
      generated_at: payload.generated_at,
      contact: contact_masked,
      counts,
      sample,
    },
    { requestId },
  );
}
