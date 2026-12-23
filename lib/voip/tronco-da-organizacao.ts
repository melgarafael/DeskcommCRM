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

/**
 * O nome do tronco da organização: o da seção `[org-<uuid>-trunk-endpoint]` em
 * `asterisk/pjsip.conf`. Derivado do id, nunca digitado — quem grava
 * (`guardar-trunk.ts`) e quem disca usam esta mesma função.
 */
export function nomeDoEndpoint(organizationId: string): string {
  return `org-${organizationId}-trunk-endpoint`;
}

/**
 * Só o passo 1: o tronco que a PRÓPRIA organização salvou e deixou ativo, ou
 * `null` (inclusive em erro de leitura). Quem precisa saber se a ligação sai
 * pelo tronco da organização ou pelo da instalação compara com o resultado de
 * `troncoDaOrganizacao`.
 *
 * A linha salva diz só SE há tronco ativo; o nome é derivado da própria
 * organização na hora de discar, nunca lido de `endpoint_name`.
 */
export async function troncoSalvoDaOrganizacao(
  supabase: SupabaseClient,
  organizationId: string,
): Promise<string | null> {
  const { data } = await supabase
    .from("voip_trunk_settings")
    .select("is_active")
    .eq("organization_id", organizationId)
    .maybeSingle();
  const salvo = data as { is_active?: boolean | null } | null;
  return salvo?.is_active === true ? nomeDoEndpoint(organizationId) : null;
}

export async function troncoDaOrganizacao(supabase: SupabaseClient, organizationId: string): Promise<string | null> {
  const salvo = await troncoSalvoDaOrganizacao(supabase, organizationId);
  if (salvo) return salvo;
  const daInstalacao = (process.env.VOIP_TRUNK_ENDPOINT ?? "").trim();
  return daInstalacao === "" ? null : daInstalacao;
}
