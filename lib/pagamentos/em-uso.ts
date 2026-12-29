/**
 * A empresa conectou a própria conta de recebimento, ou cadastrou a chave Pix dela? É o sinal da capacidade
 * `recebimento_conectado`, no molde de `lib/telefonia/em-uso.ts`: arquivo à parte
 * da conta, porque aqui não entra credencial nem cifra. Nunca lança: roda no
 * layout de `/app`, e erro de banco é "não conectada".
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";

import { lerAjustes } from "./ajustes";

export async function recebimentoConectado(db: SupabaseClient, organizationId: string): Promise<boolean> {
  try {
    const { data, error } = await db
      .from("organization_payment_gateways")
      .select("id")
      .eq("organization_id", organizationId)
      .eq("is_active", true)
      .limit(1);
    if (error) throw new Error(error.code ?? "sem_codigo");
    if (Array.isArray(data) && data.length > 0) return true;
    return (await lerAjustes(db, organizationId)).pix !== null;
  } catch (erro) {
    logger.warn("recebimento conectado: leitura falhou — tratando como não conectado", {
      organization_id: organizationId,
      detalhe: erro instanceof Error ? erro.message : "desconhecido",
    });
    return false;
  }
}
