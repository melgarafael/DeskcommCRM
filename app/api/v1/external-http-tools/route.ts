/**
 * GET  /api/v1/external-http-tools — lista as ferramentas externas HTTP da org ativa.
 * POST /api/v1/external-http-tools — cadastra uma ferramenta (admin).
 *
 * Mesma régua do banco externo (`app/api/v1/external-db/connections/route.ts`):
 * a LISTA é de qualquer autenticado e sai de `external_http_tools_safe` (sem as
 * colunas do segredo); CRIAR é `admin`, o segredo entra cifrado (AES-256-GCM) e
 * o destino é validado contra a guarda de rede ANTES de gravar. O audit registra
 * forma (slug/método/categoria), nunca segredo nem query/URL completa.
 *
 * Para o agente usar a ferramenta, o administrador escolhe o id
 * `http_externo:<slug>` em `tool_ids` da versão — não há montagem automática.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { assertDestinoResolvidoSeguro } from "@/lib/automation/outbound-ip";
import { cifrarSegredoHttp, SEGREDO_HTTP_AUSENTE } from "@/lib/external-http-tools/cifra";
import { httpExternoLigado } from "@/lib/external-http-tools/modulo";
import { criarFerramentaHttpSchema } from "@/lib/external-http-tools/schemas";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { traduzir } from "@/lib/i18n/dicionario";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const COLUNAS_SEGURAS =
  "id, organization_id, slug, description, method, url_template, params, auth_type, auth_header, secret_last4, category, enabled, timeout_ms, created_by, created_at, updated_at";

const MODULO_DESLIGADO = "O módulo de ferramentas externas HTTP está desligado nesta instalação.";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const admin = createAdminClient();
  // Módulo opcional desligado de fábrica (#2486): desligado, a rota some antes
  // de autenticar — como o banco externo — e nada do cadastro é listado.
  if (!(await httpExternoLigado(admin))) {
    return fail("modulo_desligado", MODULO_DESLIGADO, 422, { requestId });
  }
  const authz = await requireRole("viewer", { requestId, resource: "external_http_tools" });
  if (!authz.ok) return authz.response;
  const { org: activeOrg } = authz;
  if (!(await httpExternoLigado(admin, activeOrg.orgId))) {
    return fail("modulo_desligado", MODULO_DESLIGADO, 422, { requestId });
  }

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("external_http_tools_safe")
    .select(COLUNAS_SEGURAS)
    .eq("organization_id", activeOrg.orgId)
    .order("slug", { ascending: true });

  if (error) {
    return fail("internal_error", "Erro ao listar ferramentas externas.", 500, { requestId });
  }
  return ok(data ?? [], { requestId });
}

export async function POST(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const admin = createAdminClient();
  if (!(await httpExternoLigado(admin))) {
    return fail("modulo_desligado", MODULO_DESLIGADO, 422, { requestId });
  }

  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const authz = await requireRole("admin", { requestId, resource: "external_http_tools" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const { user: authUser, org: activeOrg } = authz;
  if (!(await httpExternoLigado(admin, activeOrg.orgId))) {
    return fail("modulo_desligado", MODULO_DESLIGADO, 422, { requestId });
  }

  const limite = await checkRateLimit(`external-http-tools:write:${activeOrg.orgId}`, 30, 60);
  if (!limite.allowed) {
    return fail("rate_limited", t("Muitas alterações em pouco tempo. Tente de novo em instantes."), 429, {
      requestId,
    });
  }

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return fail("invalid_request", t("Body JSON inválido."), 400, { requestId });
  }

  const parsed = criarFerramentaHttpSchema.safeParse(rawBody);
  if (!parsed.success) {
    return fail("validation_failed", t("Campos inválidos."), 422, {
      requestId,
      details: parsed.error.flatten(),
    });
  }
  const input = parsed.data;

  // O schema já barra esquema/literal privado; aqui fecha o DNS (o host pode
  // resolver para faixa interna — guarda anti-SSRF, mesma do banco externo).
  const amostra = input.url_template.replace(/\{[^{}]*\}/g, "x");
  try {
    await assertDestinoResolvidoSeguro(new URL(amostra).hostname);
  } catch {
    return fail(
      "external_http_tool_destino_bloqueado",
      t("O endereço informado não é um destino permitido pela política de rede."),
      422,
      { requestId },
    );
  }

  const segredo =
    input.auth_type === "none" ? SEGREDO_HTTP_AUSENTE : cifrarSegredoHttp(input.secret ?? "");
  const { data: created, error } = await admin
    .from("external_http_tools")
    .insert({
      organization_id: activeOrg.orgId,
      slug: input.slug,
      description: input.description,
      method: input.method,
      url_template: input.url_template,
      params: input.params,
      auth_type: input.auth_type,
      auth_header: input.auth_type === "api_key" ? (input.auth_header ?? null) : null,
      ...segredo,
      category: input.category,
      enabled: input.enabled,
      timeout_ms: input.timeout_ms,
      created_by: authUser.id,
    })
    .select(COLUNAS_SEGURAS)
    .single();

  if (error || !created) {
    if (error?.code === "23505") {
      return fail(
        "external_http_tool_slug_em_uso",
        t("Já existe uma ferramenta externa com este nome."),
        409,
        { requestId },
      );
    }
    return fail("internal_error", "Erro ao criar ferramenta externa.", 500, { requestId });
  }

  await audit({
    action: "external_http_tool.created",
    actorUserId: authUser.id,
    organizationId: activeOrg.orgId,
    resourceType: "external_http_tool",
    resourceId: created.id,
    requestId,
    metadata: {
      slug: input.slug,
      method: input.method,
      auth_type: input.auth_type,
      category: input.category,
    },
  });

  return ok(created, { status: 201, requestId });
}
