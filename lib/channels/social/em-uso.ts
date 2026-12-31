/**
 * A ORGANIZAÇÃO TEM UMA REDE SOCIAL CONECTADA? — o sinal da capacidade
 * `rede_social` (#4075).
 *
 * O gatilho "comentou num post do Instagram" só dispara com uma conta social
 * conectada; sem ela, oferecer o gatilho é dar a opção de uma regra que nunca
 * roda. O sinal é a sessão do canal social que não foi arquivada — a mesma que
 * a ingestão exige para aceitar um webhook (`./ingest.ts`).
 *
 * Mora em `lib/channels/` porque nomeia o provedor; quem pergunta
 * (`lib/organizacao/capacidades.ts`) recebe só o booleano. Nunca lança: roda
 * no layout de `/app`, e erro de banco é "não conectada", como
 * `telefoniaEmUso()`.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";
import { CHANNEL_PROVIDER_SOCIAL } from "@/lib/channels/capabilities";

export async function redeSocialEmUso(db: SupabaseClient, organizationId: string): Promise<boolean> {
  try {
    const { data, error } = await db
      .from("channel_sessions")
      .select("id")
      .eq("organization_id", organizationId)
      .eq("provider", CHANNEL_PROVIDER_SOCIAL)
      .is("archived_at", null)
      .limit(1);
    if (error) {
      logger.warn("rede social em uso: leitura recusada — tratando como não conectada", {
        organization_id: organizationId,
        detalhe: (error as { message?: string }).message,
      });
      return false;
    }
    return Array.isArray(data) && data.length > 0;
  } catch (erro) {
    logger.warn("rede social em uso: leitura falhou — tratando como não conectada", {
      organization_id: organizationId,
      detalhe: erro instanceof Error ? erro.message : String(erro),
    });
    return false;
  }
}
