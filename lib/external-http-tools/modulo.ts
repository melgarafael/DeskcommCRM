/**
 * Portão do módulo opcional `http_externo` (#2486, item 1 do caminho recomendado
 * pelo mantenedor em 17/12).
 *
 * A ferramenta externa HTTP nasce DESLIGADA de fábrica, no mesmo molde de
 * `banco_externo` e `mcp_por_agente`: sem a chave `MODULO_HTTP_EXTERNO` em
 * `platform_config` valendo `ligado`, a rota de cadastro recusa com 422
 * `modulo_desligado` e a carga do turno não lê o cadastro nem anexa ferramenta.
 * A camada por empresa (`organization_modules`) é aplicada por `moduloLigado`
 * quando a organização é informada; a instalação é teto.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { moduloLigado } from "@/lib/instalacao/modulos";

export const MODULO_HTTP_EXTERNO = "http_externo" as const;

export function httpExternoLigado(
  db: SupabaseClient,
  organizationId?: string | null,
): Promise<boolean> {
  return moduloLigado(db, MODULO_HTTP_EXTERNO, organizationId);
}
