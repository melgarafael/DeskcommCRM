/**
 * País padrão dos números SEM DDI — a leitura do banco (servidor).
 *
 * A regra de precedência mora em `resolverPaisPadraoDoTelefone`
 * (`phone-variants.ts`, pura): país explícito → padrão da fonte/importação →
 * padrão da organização → `BR`. Aqui só vive a consulta ao padrão da
 * ORGANIZAÇÃO (`organizations.default_phone_country`).
 *
 * `organizations.country` NÃO serve: é o país LEGAL (documento, lei) e muda
 * por outro motivo. Uma organização brasileira que atende o Paraguai tem
 * `country = 'BR'` e telefone padrão `PY`, e os dois são verdade ao mesmo tempo.
 *
 * NUNCA lança: telefone é dado de captação, e uma leitura que falha não pode
 * derrubar o formulário de quem está pagando anúncio. Falhou → `BR`, que é o
 * comportamento de antes desta coluna existir.
 */
import { randomId } from "@/lib/random-id";
import type { SupabaseClient } from "@supabase/supabase-js";

import { ApiError } from "@/lib/api/types";
import { type CodigoDoPais, ehCodigoDePais, resolverPaisPadraoDoTelefone } from "@/lib/channels/phone-variants";
import { logger } from "@/lib/logger";

export async function paisPadraoDoTelefoneDaOrganizacao(
  supabase: SupabaseClient,
  organizationId: string,
): Promise<CodigoDoPais> {
  try {
    const { data, error } = await supabase
      .from("organizations")
      .select("default_phone_country")
      .eq("id", organizationId)
      .maybeSingle();
    if (error) {
      logger.warn("[telefone] país padrão da organização não lido; valendo BR", {
        organizationId,
        reason: error.message,
      });
      return resolverPaisPadraoDoTelefone();
    }
    const declarado = (data as { default_phone_country?: string | null } | null)?.default_phone_country;
    return resolverPaisPadraoDoTelefone(declarado);
  } catch (e) {
    logger.warn("[telefone] país padrão da organização não lido; valendo BR", {
      organizationId,
      reason: e instanceof Error ? e.message : String(e),
    });
    return resolverPaisPadraoDoTelefone();
  }
}

/**
 * O país com que a REQUISIÇÃO lê um número sem DDI: o `phone_country` do corpo
 * (ISO-2, opcional) e, sem ele, o padrão da organização.
 *
 * O corpo escolhe só COMO ler o número — nunca de quem é o dado: a organização
 * continua vindo da sessão, e o país legal (documento) da coluna
 * `organizations.country`. Um `phone_country` que não é país conhecido é recusado
 * com 422 em vez de ignorado: ignorá-lo leria o número no país errado, calado.
 *
 * Lê uma CÓPIA do corpo; quem valida o corpo depois continua lendo o original.
 */
export async function paisDoTelefoneDaRequisicao(
  req: Request,
  supabase: SupabaseClient,
  organizationId: string,
): Promise<CodigoDoPais> {
  let declarado: unknown;
  try {
    const corpo: unknown = await req.clone().json();
    if (corpo && typeof corpo === "object") declarado = (corpo as Record<string, unknown>).phone_country;
  } catch {
    // Sem corpo JSON legível, quem valida o corpo é que responde — aqui só vale o padrão.
  }
  if (declarado !== undefined && declarado !== null && declarado !== "") {
    const iso = typeof declarado === "string" ? declarado.trim().toUpperCase() : "";
    if (!ehCodigoDePais(iso)) {
      throw new ApiError(
        422,
        "validation_error",
        { fieldErrors: { phone_country: ["Código de país desconhecido (use ISO-2, ex.: PY)."] } },
        randomId(),
        "Validation failed",
      );
    }
    return iso;
  }
  return paisPadraoDoTelefoneDaOrganizacao(supabase, organizationId);
}
