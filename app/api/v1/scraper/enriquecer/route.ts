import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * GET  /api/v1/scraper/enriquecer — quantos leads têm site e ainda não têm e-mail.
 * POST /api/v1/scraper/enriquecer — pede para a ponte visitar esses sites e preencher o e-mail.
 * Só preenche campo vazio; o trabalho aparece como uma busca na própria aba Scraper.
 */
import { randomUUID } from "node:crypto";

import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { seScraperDesligado } from "@/lib/scraper/modulo";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("agent", { requestId, resource: "contacts" });
  if (!authz.ok) return authz.response;
  const desligado = await seScraperDesligado(requestId, authz.org.orgId);
  if (desligado) return desligado;
  const { count, error } = await createAdminClient()
    .from("contacts")
    .select("id", { count: "exact", head: true })
    .eq("organization_id", authz.org.orgId)
    .is("email", null)
    .eq("is_anonymized", false)
    .not("custom_fields->>link_site", "is", null);
  if (error) return fail("internal_error", error.message, 500, { requestId });
  return ok({ com_site_sem_email: count ?? 0 }, { requestId });
}

export async function POST(): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();
  const authz = await requireRole("agent", { requestId, resource: "contacts" });
  if (!authz.ok) return authz.response;
  const desligado = await seScraperDesligado(requestId, authz.org.orgId);
  if (desligado) return desligado;
  const admin = createAdminClient();
  const { count } = await admin
    .from("scraper_buscas")
    .select("id", { count: "exact", head: true })
    .eq("organization_id", authz.org.orgId)
    .eq("modo", "enriquecer")
    .in("situacao", ["na_fila", "buscando"]);
  if ((count ?? 0) > 0) return fail("conflict", "Essa busca já está em andamento.", 409, { requestId });

  const { data, error } = await admin
    .from("scraper_buscas")
    .insert({ organization_id: authz.org.orgId, criado_por: authz.user.id, nicho: "Leads do CRM", local: "sites já cadastrados", quantidade: 200, modo: "enriquecer" })
    .select("id")
    .single();
  if (error) return fail("internal_error", error.message, 500, { requestId });
  await audit({
    organizationId: authz.org.orgId,
    actorUserId: authz.user.id,
    action: "scraper.search_requested",
    resourceType: "scraper_buscas",
    resourceId: data.id as string,
    requestId,
    metadata: { modo: "enriquecer" },
  });
  return ok(data, { status: 201, requestId });
}
