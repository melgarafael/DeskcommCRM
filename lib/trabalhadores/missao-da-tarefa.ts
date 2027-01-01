import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";
import type { Tarefa } from "@/lib/tarefas/tipos";
import { missaoDaOrigem } from "@/lib/tarefas/vocabulario-de-origem";

import { ler, trabalhadoresLigados } from "./modulo";

/** Os ids viajam no endereço da consulta: cem cabem com folga. */
const LOTE = 100;

async function emLotes<T>(ids: string[], consultar: (lote: string[]) => Promise<T[]>): Promise<T[]> {
  const lotes = Array.from({ length: Math.ceil(ids.length / LOTE) }, (_, i) => ids.slice(i * LOTE, (i + 1) * LOTE));
  return (await Promise.all(lotes.map(consultar))).flat();
}

/**
 * Diz de qual missão veio cada tarefa da equipe. Quem chama já conferiu que a pessoa pode abrir missões. Com o módulo
 * desligado, ou se a leitura falhar, a lista sai como veio: o vínculo é um atalho, e a tarefa vale sem ele.
 */
export async function anexarMissao(admin: SupabaseClient, orgId: string, tarefas: Tarefa[]): Promise<Tarefa[]> {
  if (tarefas.length === 0 || !(await trabalhadoresLigados(admin, orgId))) return tarefas;
  try {
    const origens = await emLotes(tarefas.map((t) => t.id), (ids) =>
      ler<Array<{ id: string; source_kind: string | null }>>(
        admin.from("crm_tasks").select("id, source_kind").eq("organization_id", orgId).in("id", ids), "crm_tasks",
      ));
    const missaoDe = new Map(origens.flatMap((o) => {
      const missao = missaoDaOrigem(o.source_kind);
      return missao ? [[o.id, missao] as const] : [];
    }));
    const existem = new Set((await emLotes([...new Set(missaoDe.values())], (ids) =>
      ler<Array<{ id: string }>>(
        admin.from("trabalhadores_tarefas").select("id").eq("organization_id", orgId).in("id", ids), "trabalhadores_tarefas",
      ))).map((m) => m.id));
    return tarefas.map((t) => {
      const missao = missaoDe.get(t.id);
      return missao && existem.has(missao) ? { ...t, missao_id: missao } : t;
    });
  } catch (erro) {
    logger.warn("[trabalhadores] a missão de origem das tarefas não foi lida", {
      organization_id: orgId,
      error: (erro instanceof Error ? erro.message : String(erro)).slice(0, 500),
    });
    return tarefas;
  }
}
