import type { SupabaseClient } from "@supabase/supabase-js";

interface FitScoreRule {
  id: string;
  field: string;
  operator: "equals" | "contains" | "gt" | "lt" | "in";
  value: string;
  points: number;
}

export async function calculateFitScore(
  admin: SupabaseClient,
  organizationId: string,
  leadData: Record<string, unknown>
): Promise<{ score: number; matched_rules: string[] }> {
  const { data: rules } = await admin
    .from("fit_score_rules")
    .select("*")
    .eq("organization_id", organizationId)
    .eq("is_active", true);

  if (!rules || rules.length === 0) return { score: 0, matched_rules: [] };

  let score = 0;
  const matched_rules: string[] = [];

  for (const rule of rules as FitScoreRule[]) {
    const fieldValue = leadData[rule.field];
    if (fieldValue === undefined || fieldValue === null) continue;

    const strValue = String(fieldValue);
    let matches = false;

    switch (rule.operator) {
      case "equals":
        matches = strValue.toLowerCase() === rule.value.toLowerCase();
        break;
      case "contains":
        matches = strValue.toLowerCase().includes(rule.value.toLowerCase());
        break;
      case "gt":
        matches = Number(strValue) > Number(rule.value);
        break;
      case "lt":
        matches = Number(strValue) < Number(rule.value);
        break;
      case "in": {
        const allowed = rule.value.split(",").map((v) => v.trim().toLowerCase());
        matches = allowed.includes(strValue.toLowerCase());
        break;
      }
    }

    if (matches) {
      score += rule.points;
      matched_rules.push(rule.id);
    }
  }

  return { score, matched_rules };
}

export function getFitScoreLevel(score: number): "high" | "medium" | "low" {
  if (score >= 70) return "high";
  if (score >= 40) return "medium";
  return "low";
}
