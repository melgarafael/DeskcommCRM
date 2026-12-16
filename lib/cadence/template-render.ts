import type { SupabaseClient } from "@supabase/supabase-js";
import type { TemplateContext, TEMPLATE_VARIABLES } from "@/lib/cadence/types";

const VARIABLE_PATTERN = /\{\{(\w+)\}\}/g;

export function renderTemplate(template: string, context: TemplateContext): string {
  return template.replace(VARIABLE_PATTERN, (match, key: string) => {
    const value = context[key as (typeof TEMPLATE_VARIABLES)[number]];
    return value !== undefined && value !== "" ? value : match;
  });
}

function str(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value).trim();
}

export function buildTemplateContext(
  lead: Record<string, unknown> | null,
  contact: Record<string, unknown> | null,
  user: Record<string, unknown> | null,
  pipeline: Record<string, unknown> | null,
  stage: Record<string, unknown> | null,
): TemplateContext {
  const firstName = str(contact?.first_name);
  const lastName = str(contact?.last_name);

  return {
    primeiro_nome: firstName || str(lead?.name)?.split(" ")[0] || "",
    nome_completo: [firstName, lastName].filter(Boolean).join(" ") || str(lead?.name),
    empresa: str(lead?.company_name) || str(contact?.company) || "",
    cargo: str(contact?.job_title) || "",
    email: str(contact?.email) || "",
    telefone: str(contact?.phone) || "",
    cidade: str(contact?.city) || "",
    estado: str(contact?.state) || "",
    site: str(lead?.website) || "",
    vendedor: str(user?.name) || str(user?.full_name) || "",
    pipeline: str(pipeline?.name) || "",
    estagio: str(stage?.name) || "",
  };
}

export async function fetchAndBuildContext(
  admin: SupabaseClient,
  organizationId: string,
  leadId: string,
  contactId: string | null,
): Promise<TemplateContext> {
  const [leadRes, contactRes] = await Promise.all([
    admin
      .from("crm_leads")
      .select("*, crm_pipelines(name), crm_pipeline_stages(name), profiles!crm_leads_assigned_to_fkey(name, full_name)")
      .eq("id", leadId)
      .eq("organization_id", organizationId)
      .maybeSingle(),
    contactId
      ? admin
          .from("contacts")
          .select("*")
          .eq("id", contactId)
          .maybeSingle()
      : Promise.resolve({ data: null }),
  ]);

  const lead = leadRes.data;
  const contact = contactRes.data;

  return buildTemplateContext(
    lead,
    contact,
    lead?.profiles ?? null,
    lead?.crm_pipelines ?? null,
    lead?.crm_pipeline_stages ?? null,
  );
}
