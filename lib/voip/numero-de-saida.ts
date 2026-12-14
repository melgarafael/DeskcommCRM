/**
 * POR QUAL NÚMERO A LIGAÇÃO SAI? — a régua de elegibilidade do caller ID.
 *
 * Até aqui o caller ID da ligação SIP era UM só por instalação, vindo de
 * `VOIP_DEFAULT_CALLER_ID`, mesmo com a organização cadastrando os próprios
 * números (DIDs) em `phone_numbers` — que até então só serviam à ENTRADA
 * (`fn_resolve_inbound_number`, migration 0347). Uma organização com dois
 * números não tinha como ligar pelo número certo, e é o mesmo número que o
 * seletor de canal do Cold Call (issue #6028) vai precisar mostrar.
 *
 * Regra, uma só:
 *  1. quem liga pode PEDIR um número (o id vem do corpo da rota);
 *  2. o número pedido só vale se estiver na lista de números da PRÓPRIA
 *     organização e estiver ATIVO — o pedido nunca escolhe número de outra
 *     organização, nem número desligado;
 *  3. sem pedido válido não há escolha implícita aqui: quem chama decide o que
 *     fazer (hoje, a rota cai no env da instalação).
 *
 * O `number` do pedido NUNCA vem do corpo: só o id. O número sai do banco, o
 * que impede mandar um caller ID arbitrário (spoofing) pela API.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

/** O que a régua precisa saber de um número — mais nada (nem tronco, nem dono). */
export interface NumeroDaOrganizacao {
  id: string;
  number: string;
  label: string | null;
  is_active: boolean;
}

/**
 * O número da organização só vale como caller ID quando a ligação sai pelo
 * tronco que a PRÓPRIA organização cadastrou. No tronco da instalação quem
 * responde pelo número de saída é o operador (`VOIP_DEFAULT_CALLER_ID`).
 */
export const NUMERO_DE_SAIDA_EXIGE_TRONCO_DA_ORGANIZACAO = {
  code: "from_number_requires_org_trunk",
  message:
    "Para ligar por um número da organização, cadastre o trunk em Configurações › Trunk SIP.",
  status: 422,
} as const;

export const NUMERO_DE_SAIDA_INVALIDO = {
  code: "from_number_invalid",
  message:
    "Esse número não é um número ativo desta organização. Escolha um dos números cadastrados em Telefonia.",
  status: 422,
} as const;

/**
 * O número pedido, se for um número ATIVO da organização; senão `null`.
 *
 * `null` também para pedido vazio: escolher "o primeiro ativo" sozinho mudaria
 * o caller ID de quem hoje liga pelo env, sem ninguém pedir — a escolha
 * implícita é decisão de produto, não desta função.
 */
export function numeroElegivel(
  numeros: readonly NumeroDaOrganizacao[],
  pedidoId: string | null | undefined,
): NumeroDaOrganizacao | null {
  if (!pedidoId) return null;
  return numeros.find((n) => n.id === pedidoId && n.is_active) ?? null;
}

/**
 * Os números da organização, do mais antigo para o mais novo — ativos E
 * inativos, porque o seletor precisa mostrar o inativo com o motivo (o pedido
 * por ele é recusado por `numeroElegivel`, não por sumir da lista).
 *
 * Erro de leitura devolve `null`, nunca `[]`: lista vazia faria a rota
 * responder "não é número ativo" (422) a uma falha do banco, e quem lê a
 * resposta iria procurar defeito no número em vez de no servidor.
 */
export async function numerosDaOrganizacao(
  supabase: SupabaseClient,
  organizationId: string,
): Promise<NumeroDaOrganizacao[] | null> {
  const { data, error } = await supabase
    .from("phone_numbers")
    .select("id, number, label, is_active")
    .eq("organization_id", organizationId)
    .order("created_at", { ascending: true });
  if (error) return null;
  return (data ?? []) as NumeroDaOrganizacao[];
}
