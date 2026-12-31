/**
 * LEITURA COMERCIAL EXPLICÁVEL (#4088) — GET somente leitura.
 *
 * Devolve, por negócio aberto, o indicador (`risco`, `oportunidade`,
 * `acompanhar`, `insuficiente`) e os motivos com o dado de origem. Compõe o
 * score e o radar existentes; NÃO envia mensagem, NÃO grava nota e NÃO move
 * card. A visão é gerencial (`manager`) e o escopo da organização vem de
 * `requireRole`, nunca da query string.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { portaDaAplicacao } from "@/lib/db";
import { traduzir } from "@/lib/i18n/dicionario";
import { IDIOMA_PADRAO } from "@/lib/i18n/idiomas";
import { carregaLeiturasComerciais } from "@/lib/leads/leitura-comercial";

export const dynamic = "force-dynamic";

const querySchema = z.object({
  limite: z.coerce.number().int().min(1).max(200).default(50),
  /** Um negócio só (o dossiê); sem ele, a lista da organização (o Radar). */
  lead_id: z.string().uuid().optional(),
});

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("manager", {
    requestId,
    resource: "leads_leitura_comercial",
  });
  if (!authz.ok) return authz.response;

  const t = (texto: string) =>
    traduzir(texto, authz.user.idioma ?? IDIOMA_PADRAO);

  const parsed = querySchema.safeParse(
    Object.fromEntries(new URL(req.url).searchParams.entries()),
  );
  if (!parsed.success) {
    return fail("validation_failed", t("Query inválida."), 422, {
      requestId,
      details: parsed.error.flatten(),
    });
  }

  const agora = new Date();
  try {
    const itens = await carregaLeiturasComerciais(portaDaAplicacao(), {
      organizationId: authz.org.orgId,
      limite: parsed.data.limite,
      leadId: parsed.data.lead_id,
      agora,
      idioma: authz.user.idioma ?? IDIOMA_PADRAO,
    });
    return ok(
      { itens, gerado_em: agora.toISOString(), modo: "somente_leitura" },
      { requestId },
    );
  } catch {
    return fail("internal_error", t("Falha ao carregar a leitura comercial."), 500, {
      requestId,
    });
  }
}
