import { createAdminClient } from "@/lib/supabase/admin";

export interface RequiredFieldConfig {
  field: string;
  label: string;
  type: "text" | "number" | "select";
  options?: string[];
}

export async function getRequiredFieldsForWin(
  admin: ReturnType<typeof createAdminClient>,
  organizationId: string
): Promise<RequiredFieldConfig[]> {
  const { data } = await admin
    .from("organizations")
    .select("settings")
    .eq("id", organizationId)
    .single();

  if (!data?.settings) return [];
  const settings = data.settings as Record<string, unknown>;
  return (settings.required_fields_for_win as RequiredFieldConfig[]) ?? [];
}

export function validateRequiredFields(
  fields: RequiredFieldConfig[],
  leadData: Record<string, unknown>
): { valid: boolean; missing: string[] } {
  const missing: string[] = [];
  for (const f of fields) {
    const val = leadData[f.field];
    if (val === undefined || val === null || val === "") {
      missing.push(f.label);
    }
  }
  return { valid: missing.length === 0, missing };
}
