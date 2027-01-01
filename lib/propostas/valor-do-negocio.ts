/**
 * O total de uma proposta enviada vira o valor do negócio, a menos que o negócio
 * já tenha venda registrada (#5254).
 *
 * Com venda (`crm_leads.valor_pelas_vendas = true`, migration 9450), `value_cents`
 * é a soma das vendas, gravada pelo gatilho em `vendas_registradas`, que não
 * dispara num UPDATE de `crm_leads`. Gravar o total da proposta por cima deixava
 * o card com um número e o painel de vendas com outro até a próxima mudança numa
 * venda. É a mesma regra que o PATCH do lead aplica (`app/api/v1/leads/_handler.ts`).
 *
 * Em outra moeda, o valor também fica como está: o número da proposta sairia com
 * o rótulo da moeda do negócio, e R$ 5.500 viraria US$ 5.500.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { MOEDA_PADRAO } from "@/lib/money";

/**
 * O negócio declara uma moeda diferente da proposta? A proposta usa a moeda que a
 * organização tinha quando ela nasceu; o negócio guarda a dele mesmo que a
 * organização troque depois.
 *
 * `'BRL'` conta como "não declarada", como na comanda do ganho (#2475): é o default
 * da coluna, e não dá para separar o real escolhido do real que ninguém escolheu.
 * Esse negócio, e o que não tem moeda gravada, seguem recebendo o valor.
 */
export function negocioEmOutraMoeda(
  moedaDoNegocio: string | null | undefined,
  moedaDaProposta: string,
): boolean {
  return Boolean(moedaDoNegocio) && moedaDoNegocio !== MOEDA_PADRAO && moedaDoNegocio !== moedaDaProposta;
}

/**
 * Grava `totalCents` como valor do negócio quando ele não é calculado pelas vendas.
 * Devolve se alguma linha mudou: quem chama só registra `proposal_value_changed`
 * quando o valor de fato mudou.
 */
export async function gravarValorDaPropostaNoNegocio(
  admin: SupabaseClient,
  alvo: { organizationId: string; leadId: string; totalCents: number },
): Promise<boolean> {
  const { data } = await admin
    .from("crm_leads")
    .update({ value_cents: alvo.totalCents })
    .eq("organization_id", alvo.organizationId)
    .eq("id", alvo.leadId)
    .eq("valor_pelas_vendas", false)
    .select("id");
  return (data?.length ?? 0) > 0;
}
