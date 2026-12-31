/**
 * O gate do módulo Hotelaria: a instalação TEM o módulo, a empresa está
 * OPERANTE e ESTA empresa o ligou (`settings.hotelaria.ativa`).
 *
 * Molde de `cadenciasLigadas` (`lib/cadencias/modulo.ts`). `hotelaria` é módulo
 * de TABELA (ADR-0002): sem a instalação, as tabelas nem existem; sem a chave
 * da empresa, a organização que não é hotel não vê nada. Rotas, crons, handlers
 * e o bloco da conversa perguntam aqui — e o menu, os gatilhos e as
 * ferramentas da IA leem a mesma soma pela capacidade `hotelaria`
 * (`lib/organizacao/capacidades.ts`).
 *
 * Nunca lança: erro de banco = desligado (falha fechada). Sem memo: desligar
 * precisa valer para a próxima entrega do webhook.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { moduloLigado } from "@/lib/instalacao/modulos";
import { ehOperante } from "@/lib/organizacao/operante";
import { HOTELARIA_CHAVE, hotelariaAtivaNaEmpresa } from "@/lib/schemas/settings";

export { HOTELARIA_CHAVE };

export async function hotelariaLigada(db: SupabaseClient, orgId: string): Promise<boolean> {
  try {
    if (!(await moduloLigado(db, "hotelaria", orgId))) return false;
    const { data, error } = await db.from("organizations").select("settings, status").eq("id", orgId).maybeSingle();
    return !error && ehOperante(data?.status) && hotelariaAtivaNaEmpresa(data?.settings);
  } catch {
    return false;
  }
}
