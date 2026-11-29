import "server-only";
import { getSkillsPool } from "@/lib/ai/skills/db";
import { logger } from "@/lib/logger";

export const PONTOS_DO_ASSISTENTE = ["gerencial_chat", "gerencial_followup", "gerencial_automacao"] as const;
export function pontoDoAssistente(id: string): boolean {
  return PONTOS_DO_ASSISTENTE.some((ponto) => ponto === id);
}
export type CustoDoAssistente = {
  chamadas: number;
  sem_preco: number;
  custo_cents: number | null;
};

/** Um retrato por empresa e janela. SUM ignora NULL e devolve NULL se faltar todo preço. */
export async function custoDoAssistente(orgId: string): Promise<CustoDoAssistente | null> {
  try {
    const { rows } = await getSkillsPool().query<CustoDoAssistente>(
      `select count(*)::int as chamadas, count(*) filter (where cost_cents is null)::int as sem_preco,
              sum(cost_cents)::float8 as custo_cents
         from public.llm_calls
        where organization_id = $1 and purpose = any($2::text[])
          and created_at >= now() - interval '30 days' and created_at <= now()`,
      [orgId, PONTOS_DO_ASSISTENTE],
    );
    return rows[0] ?? null;
  } catch {
    logger.warn("assistente.custo_indisponivel", { organization_id: orgId });
    return null;
  }
}
