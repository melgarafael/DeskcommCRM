/**
 * Enriquecimento de empresa via BrasilAPI — não bloqueia o INSERT.
 * Atualiza enrichment_status e brasilapi_raw; pronto para retry.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import {
  createBrasilApiClient,
  mapBrasilApiToCompanyFields,
} from "@/lib/brasil-api/client";
import { formatCnpj, normalizeCnpj } from "@/lib/crm-b2b/normalize";
import { perfilDaOrganizacao } from "@/lib/legal/perfil-do-pais";
import { logger } from "@/lib/logger";

type SB = SupabaseClient;
type EnrichmentResult = { status: "completed" | "failed" | "skipped"; error?: string };

/**
 * A resposta da BrasilAPI traz o quadro de sócios (`qsa`): nome e parte do CPF
 * de gente que não é cliente de ninguém aqui. Nenhuma tela usa, e guardar seria
 * dado pessoal sem finalidade nem caminho de anonimização — sai antes de gravar.
 */
function semSocios(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const { qsa: _qsa, ...resto } = raw as Record<string, unknown>;
  return resto;
}

export async function enrichCompanyFromBrasilApi(
  supabase: SB,
  opts: { organizationId: string; companyId: string; cnpj?: string | null },
): Promise<EnrichmentResult> {
  const { organizationId, companyId } = opts;

  // Fora do Brasil o número não é CNPJ e NÃO pode sair daqui: o РНОКПП é dado
  // pessoal. Nada é consultado nem gravado.
  const perfil = await perfilDaOrganizacao(supabase, organizationId);
  if (perfil.empresa.registro) return { status: "skipped" };

  const { data: row, error: loadErr } = await supabase
    .from("companies")
    .select("id, cnpj, normalized_cnpj, enrichment_status")
    .eq("organization_id", organizationId)
    .eq("id", companyId)
    .maybeSingle();

  if (loadErr || !row) {
    return { status: "failed", error: loadErr?.message ?? "empresa não encontrada" };
  }

  const { normalized_cnpj: documentoNormalizado, cnpj: documento } = row;
  const normalized = normalizeCnpj(documentoNormalizado ?? documento);
  if (opts.cnpj != null && normalizeCnpj(opts.cnpj) !== normalized) {
    return { status: "skipped" };
  }

  // Match the document read before the remote request in the UPDATE itself.
  // A separate read after the request would leave a race with a company edit.
  async function atualizarSeAtual(patch: Record<string, unknown>): Promise<EnrichmentResult | null> {
    let query = supabase
      .from("companies")
      .update(patch)
      .eq("organization_id", organizationId)
      .eq("id", companyId);
    if (documentoNormalizado == null) {
      query = query.is("normalized_cnpj", null);
      query = documento == null ? query.is("cnpj", null) : query.eq("cnpj", documento);
    } else {
      query = query.eq("normalized_cnpj", documentoNormalizado);
    }
    const { data, error } = await query.select("id").maybeSingle();
    if (error) return { status: "failed", error: error.message };
    return data ? null : { status: "skipped" };
  }

  if (!normalized) {
    const resultado = await atualizarSeAtual({
      enrichment_status: "failed",
      enrichment_error: "CNPJ inválido para enriquecimento",
      enriched_at: new Date().toISOString(),
    });
    return resultado ?? { status: "failed", error: "CNPJ inválido" };
  }

  const inicio = await atualizarSeAtual({ enrichment_status: "processing", enrichment_error: null });
  if (inicio) return inicio;

  const client = createBrasilApiClient();
  const result = await client.lookupCnpj(normalized);

  if (!result.ok) {
    const resultado = await atualizarSeAtual({
      enrichment_status: "failed",
      enrichment_error: `${result.code}: ${result.message}`,
      enriched_at: new Date().toISOString(),
      normalized_cnpj: normalized,
      // Uma falha de enriquecimento NÃO pode trocar o CNPJ formatado pelo
      // valor sem máscara (relato #1937: `33547054000120` no lugar de
      // `33.547.054/0001-20`). O dígito fica em normalized_cnpj.
      cnpj: formatCnpj(normalized),
    });
    if (resultado) return resultado;
    logger.warn("companies.enrich_failed", {
      organization_id: organizationId,
      company_id: companyId,
      code: result.code,
    });
    return { status: "failed", error: result.message };
  }

  const fields = mapBrasilApiToCompanyFields(result.data);
  const resultado = await atualizarSeAtual({
    ...fields,
    normalized_cnpj: normalized,
    cnpj: formatCnpj(normalized),
    enrichment_status: "completed",
    enrichment_error: null,
    enriched_at: new Date().toISOString(),
    brasilapi_raw: semSocios(result.raw),
  });
  return resultado ?? { status: "completed" };
}
