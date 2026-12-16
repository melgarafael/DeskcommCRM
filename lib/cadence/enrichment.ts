import type { SupabaseClient } from "@supabase/supabase-js";

interface EnrichmentResult {
  provider: string;
  status: "success" | "not_found" | "error" | "rate_limited";
  fields: Record<string, string>;
}

async function enrichFromProvider(
  provider: string,
  _apiKey: string,
  _leadData: Record<string, unknown>,
): Promise<EnrichmentResult> {
  // Stubs por provider - integracoes reais serao adicionadas quando API keys forem configuradas
  return { provider, status: "not_found", fields: {} };
}

export async function runWaterfall(
  admin: SupabaseClient,
  organizationId: string,
  leadId: string,
  contactId?: string | null,
): Promise<{ ok: true; fieldsEnriched: string[]; logs: EnrichmentResult[] } | { ok: false; error: string }> {
  const { data: providers, error: provErr } = await admin
    .from("enrichment_providers")
    .select("*")
    .eq("organization_id", organizationId)
    .eq("is_active", true)
    .order("priority", { ascending: true });

  if (provErr) return { ok: false, error: "Erro ao buscar providers." };
  if (!providers?.length) return { ok: false, error: "Nenhum provider ativo." };

  const { data: lead } = await admin
    .from("crm_leads")
    .select("*")
    .eq("id", leadId)
    .single();

  if (!lead) return { ok: false, error: "Lead nao encontrado." };

  const enrichedFields = new Set<string>();
  const logs: EnrichmentResult[] = [];

  for (const prov of providers) {
    const result = await enrichFromProvider(
      prov.provider,
      prov.api_key_encrypted ?? "",
      lead as Record<string, unknown>,
    );
    logs.push(result);

    await admin.from("enrichment_logs").insert({
      organization_id: organizationId,
      lead_id: leadId,
      contact_id: contactId ?? null,
      provider: prov.provider,
      response_status: result.status,
      fields_enriched: Object.keys(result.fields),
      credits_used: result.status === "success" ? 1 : 0,
      raw_response: result.fields,
    });

    if (result.status === "success" && Object.keys(result.fields).length > 0) {
      const updates: Record<string, string> = {};
      for (const [key, value] of Object.entries(result.fields)) {
        if (!enrichedFields.has(key)) {
          updates[key] = value;
          enrichedFields.add(key);
        }
      }
      if (Object.keys(updates).length > 0) {
        await admin.from("crm_leads").update(updates).eq("id", leadId);
      }
    }
  }

  return { ok: true, fieldsEnriched: [...enrichedFields], logs };
}
