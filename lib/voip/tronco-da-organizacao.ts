/**
 * QUAL TRONCO SIP ESTA ORGANIZAÇÃO USA? — uma resposta só, para toda rota de voz.
 *
 * Ordem:
 *  1. o tronco salvo pela organização em `voip_trunk_settings`
 *     (Configurações › Trunk SIP, migration 0349), se estiver ATIVO;
 *  2. o tronco da INSTALAÇÃO em `VOIP_TRUNK_ENDPOINT` (compatibilidade com quem
 *     configurou por env antes da tela existir);
 *  3. nenhum: `null`, e quem chama recusa com 422 `trunk_not_configured`.
 *
 * Por que existe: a ordem acima morava inline em `app/api/v1/calls/route.ts`,
 * e `app/api/v1/phone-numbers/route.ts` lia SÓ o env. Uma organização que
 * cadastrou o tronco na tela ligava para fora, mas não conseguia cadastrar o
 * número (DID) — recebia "Troncal de voz não configurado no servidor." em toda
 * instalação sem `VOIP_TRUNK_ENDPOINT`, que é o estado de fábrica.
 *
 * Erro de leitura do banco não é "sem tronco salvo" no sentido de recusar:
 * cai para o env, como antes, e só sem env vira `null`.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

export const TRONCO_NAO_CONFIGURADO = {
  code: "trunk_not_configured",
  message: "Nenhum trunk SIP ativo nesta organização. Cadastre-o em Configurações › Trunk SIP.",
  status: 422,
} as const;

export async function troncoDaOrganizacao(supabase: SupabaseClient, organizationId: string): Promise<string | null> {
  const { data } = await supabase
    .from("voip_trunk_settings")
    .select("endpoint_name, is_active")
    .eq("organization_id", organizationId)
    .maybeSingle();
  const salvo = data as { endpoint_name?: string | null; is_active?: boolean | null } | null;
  if (salvo?.is_active === true && (salvo.endpoint_name ?? "").trim() !== "") {
    return salvo.endpoint_name!.trim();
  }
  const daInstalacao = (process.env.VOIP_TRUNK_ENDPOINT ?? "").trim();
  return daInstalacao === "" ? null : daInstalacao;
}
