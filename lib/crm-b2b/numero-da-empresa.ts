/**
 * O número da empresa do cliente, onde o país NÃO usa CNPJ.
 *
 * `registro` ausente = Brasil e todo país sem régua própria: cada função devolve
 * exatamente o que `normalize.ts` devolve. A coluna continua `cnpj` /
 * `normalized_cnpj` em todos os países.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { formatCnpj, MENSAGEM_DE_CNPJ_INVALIDO, normalizeCnpj } from "@/lib/crm-b2b/normalize";
import {
  perfilDaOrganizacao,
  tipoDeEmpresa,
  type RegistroDeEmpresaDoPais,
  type TipoDeEmpresa,
} from "@/lib/legal/perfil-do-pais";

type Registro = RegistroDeEmpresaDoPais | undefined;
type Tipo = TipoDeEmpresa | null | undefined;

export async function registroDaOrganizacao(
  supabase: SupabaseClient,
  organizationId: string,
): Promise<Registro> {
  return (await perfilDaOrganizacao(supabase, organizationId)).empresa.registro;
}

/** O número normalizado, ou `null` quando não fecha com o documento do tipo. */
export function normalizaNumero(valor: string, registro?: Registro, tipo?: Tipo): string | null {
  if (!registro) return normalizeCnpj(valor);
  return registro.valida(valor, tipo ?? null) ? registro.normaliza(valor) : null;
}

export function formataNumero(normalizado: string, registro?: Registro): string {
  return registro ? normalizado : formatCnpj(normalizado);
}

export function mensagemDeNumeroInvalido(registro?: Registro, tipo?: Tipo): string {
  return registro ? registro.mensagemInvalido(tipo ?? null) : MENSAGEM_DE_CNPJ_INVALIDO;
}

/**
 * Edição parcial: o documento depende do tipo, então a metade que não veio no
 * pedido sai da linha gravada. Devolve a recusa, ou `null` quando o par fecha.
 * Empresa inexistente passa: quem responde 404 é o handler.
 */
export async function recusaDoParTipoENumero(
  supabase: SupabaseClient,
  onde: { organizationId: string; id: string },
  registro: RegistroDeEmpresaDoPais,
  pedido: { cnpj?: string | null; legal_nature?: TipoDeEmpresa | null },
): Promise<string | null> {
  if (pedido.cnpj === undefined && pedido.legal_nature === undefined) return null;
  const { data, error } = await supabase
    .from("companies")
    .select("legal_nature, normalized_cnpj")
    .eq("organization_id", onde.organizationId)
    .eq("id", onde.id)
    .maybeSingle();
  if (error) throw new Error(error.message);
  const tipo =
    pedido.legal_nature === undefined ? tipoDeEmpresa(data?.legal_nature) : pedido.legal_nature;
  const numero =
    pedido.cnpj === undefined ? (data?.normalized_cnpj as string | null | undefined) : pedido.cnpj;
  if (!numero || normalizaNumero(numero, registro, tipo)) return null;
  return mensagemDeNumeroInvalido(registro, tipo);
}
