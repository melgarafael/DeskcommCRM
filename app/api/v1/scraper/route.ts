import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * GET  /api/v1/scraper — as últimas buscas de empresas da organização, com o que cada uma achou.
 * POST /api/v1/scraper — pede uma busca. Quem executa é `scripts/scraper-ponte.ts`, na máquina da
 * empresa: esta rota só põe o pedido na fila.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";

import { ApiError } from "@/lib/api/types";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { seScraperDesligado } from "@/lib/scraper/modulo";
import { traduzir } from "@/lib/i18n/dicionario";
import { validateRequest } from "@/lib/schemas/_validate";
import { LIMITE_DE_BUSCAS_ATIVAS, novaBuscaSchema } from "@/lib/scraper/regras";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const COLUNAS = "id, nicho, local, quantidade, modo, lat, lon, raio_km, situacao, erro, empresas, importadas, created_at, concluida_em";
const ULTIMAS_BUSCAS = 12;

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("agent", { requestId, resource: "crm_leads" });
  if (!authz.ok) return authz.response;
  const desligado = await seScraperDesligado(requestId, authz.org.orgId);
  if (desligado) return desligado;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("scraper_buscas")
    .select(COLUNAS)
    .eq("organization_id", authz.org.orgId)
    .order("created_at", { ascending: false })
    .limit(ULTIMAS_BUSCAS);
  if (error) return fail("internal_error", t("Não foi possível carregar as buscas."), 500, { requestId });
  return ok(data ?? [], { requestId });
}

export async function POST(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("agent", { requestId, resource: "crm_leads" });
  if (!authz.ok) return authz.response;
  const desligado = await seScraperDesligado(requestId, authz.org.orgId);
  if (desligado) return desligado;
  const orgId = authz.org.orgId;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);

  let entrada;
  try {
    entrada = await validateRequest(novaBuscaSchema, req);
  } catch (err) {
    if (err instanceof ApiError) return fail(err.code, err.message, err.status, { requestId });
    throw err;
  }

  const admin = createAdminClient();
  const { count, error: erroDaContagem } = await admin
    .from("scraper_buscas")
    .select("id", { count: "exact", head: true })
    .eq("organization_id", orgId)
    .in("situacao", ["na_fila", "buscando"]);
  if (erroDaContagem) return fail("internal_error", t("Não foi possível pedir a busca."), 500, { requestId });
  if ((count ?? 0) >= LIMITE_DE_BUSCAS_ATIVAS) {
    return fail("conflict", t("Já há buscas demais em andamento. Espere uma terminar."), 409, { requestId });
  }

  const { data, error } = await admin
    .from("scraper_buscas")
    .insert({ organization_id: orgId, criado_por: authz.user.id, ...entrada })
    .select(COLUNAS)
    .single();
  if (error) return fail("internal_error", t("Não foi possível pedir a busca."), 500, { requestId });

  await audit({
    organizationId: orgId,
    actorUserId: authz.user.id,
    action: "scraper.search_requested",
    resourceType: "scraper_buscas",
    resourceId: data.id as string,
    requestId,
    metadata: entrada,
  });
  return ok(data, { status: 201, requestId });
}
