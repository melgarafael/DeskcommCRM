/**
 * O gate do módulo PAGAMENTO NA CONVERSA (issue #4058, fatia 2).
 *
 * O módulo `link_de_pagamento` é de TABELA (ADR-0002): sem a instalação as
 * tabelas do módulo (`pagamento_envios` e `pagamento_comprovantes`) nem
 * existem. Instalado, a EMPRESA ainda decide ligar o uso pelo interruptor
 * `settings.pagamento_na_conversa.ativa` — organização sem a chave não vê a
 * tela nem alcança as rotas da fatia 2.
 *
 * Molde de `hotelariaLigada` (`lib/hotelaria/modulo.ts`): nunca lança; erro de
 * banco ou chave ilegível = desligado (falha fechada). Sem memo: desligar pela
 * empresa precisa valer na próxima requisição.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { moduloLigado } from "@/lib/instalacao/modulos";
import { ehOperante } from "@/lib/organizacao/operante";
import {
  PAGAMENTO_NA_CONVERSA_CHAVE,
  pagamentoNaConversaAtivoNaEmpresa,
} from "@/lib/schemas/settings";

export { PAGAMENTO_NA_CONVERSA_CHAVE };

/** O módulo está INSTALADO nesta instância? É o teto de todas as orgs. */
export async function linkDePagamentoInstalado(db: SupabaseClient): Promise<boolean> {
  try {
    return await moduloLigado(db, "link_de_pagamento");
  } catch {
    return false;
  }
}

/**
 * O módulo está instalado E ligado para ESTA empresa, que precisa estar
 * operante. É o portão das rotas novas e da tela de uso da fatia 2.
 */
export async function pagamentoNaConversaLigado(
  db: SupabaseClient,
  orgId: string,
): Promise<boolean> {
  try {
    if (!orgId) return false;
    if (!(await moduloLigado(db, "link_de_pagamento", orgId))) return false;
    const { data, error } = await db
      .from("organizations")
      .select("settings, status")
      .eq("id", orgId)
      .maybeSingle();
    return !error && ehOperante(data?.status) && pagamentoNaConversaAtivoNaEmpresa(data?.settings);
  } catch {
    return false;
  }
}
