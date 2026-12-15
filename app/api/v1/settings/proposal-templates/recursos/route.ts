import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { lerCorpoComTeto } from "@/lib/api/corpo-com-teto";
import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { traduzir } from "@/lib/i18n/dicionario";
import { guardarImagensDoLayout, RecursoDoLayoutInvalido } from "@/lib/propostas/html/recursos";
import { MAXIMO_HTML_LAYOUT, MAXIMO_RECURSOS_LAYOUT } from "@/lib/propostas/html/recursos-identidade";
import { sePropostasDesligadas } from "@/lib/propostas/porta";
import { createAdminClient } from "@/lib/supabase/admin";

export async function POST(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const suporte = await requireSupportWrite();
  if (suporte) return suporte;
  const authz = await requireRole("manager", { requestId, resource: "proposal_templates" });
  if (!authz.ok) return authz.response;
  const desligada = await sePropostasDesligadas(authz.org.orgId, requestId);
  if (desligada) return desligada;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const corpo = await lerCorpoComTeto(req, MAXIMO_HTML_LAYOUT + MAXIMO_RECURSOS_LAYOUT + 64 * 1024, { requestId, idioma: authz.user.idioma });
  if (!corpo.ok) return corpo.response;
  const form = await corpo.corpo.formData().catch(() => null);
  const html = z.string().min(1).max(MAXIMO_HTML_LAYOUT).safeParse(form?.get("layout_html"));
  const arquivos = form?.getAll("imagens") ?? [];
  if (!html.success || !arquivos.length || arquivos.length > 20 || arquivos.some((a) => !(a instanceof File))) {
    return fail("validation_failed", t("Informe o HTML e envie de 1 a 20 imagens."), 422, { requestId });
  }
  try {
    const layout = await guardarImagensDoLayout(createAdminClient(), authz.org.orgId, html.data, arquivos as File[]);
    void audit({ action: "proposal_template.resources_uploaded", actorUserId: authz.user.id,
      organizationId: authz.org.orgId, resourceType: "proposal_templates", resourceId: null, requestId,
      metadata: { arquivos: arquivos.length } });
    return ok({ layout_html: layout }, { requestId });
  } catch (erro) {
    return fail(erro instanceof RecursoDoLayoutInvalido ? "validation_failed" : "internal_error",
      t(erro instanceof RecursoDoLayoutInvalido ? erro.message : "Não foi possível guardar as imagens do layout."),
      erro instanceof RecursoDoLayoutInvalido ? 422 : 500, { requestId });
  }
}
