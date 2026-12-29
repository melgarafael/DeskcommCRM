/**
 * GET   /api/v1/settings/aviso-de-quem-atende — o aviso ao cliente (#7065).
 * PATCH /api/v1/settings/aviso-de-quem-atende — grava (admin).
 *
 * Ler é `manager`+ (é quem vê Configurações › Atendimento); LIGAR é de quem
 * administra a empresa, como a pesquisa de satisfação (`settings/atendimento`):
 * a frase sai em nome da empresa para todo cliente assumido ou transferido.
 *
 * Mesma forma de `settings/assinatura`: merge NÃO destrutivo do jsonb, e leitura
 * que falhou PARA a gravação (tratá-la como `{}` apagaria o resto do settings).
 */
import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { avisoDeQuemAtende, avisoEntradaSchema, CHAVE_DO_AVISO } from "@/lib/atendimento/aviso-de-quem-atende";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { traduzir } from "@/lib/i18n/dicionario";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

async function lerSettings(orgId: string) {
  const { data, error } = await createAdminClient()
    .from("organizations")
    .select("settings")
    .eq("id", orgId)
    .maybeSingle();
  if (error) return { error };
  return { settings: ((data as { settings?: Record<string, unknown> } | null)?.settings ?? {}) as Record<string, unknown> };
}

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "attendant_notice" });
  if (!authz.ok) return authz.response;

  const lido = await lerSettings(authz.org.orgId);
  if ("error" in lido) return fail("internal_error", lido.error?.message ?? "", 500, { requestId });
  return ok(avisoDeQuemAtende(lido.settings) ?? { ativo: false, texto: null }, { requestId });
}

export async function PATCH(req: NextRequest): Promise<Response> {
  const negado = await requireSupportWrite();
  if (negado) return negado;

  const requestId = randomUUID();
  const authz = await requireRole("admin", { requestId, resource: "attendant_notice", allowPlatformAdmin: true });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);

  const parsed = avisoEntradaSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return fail("validation_failed", t("Escreva o texto do aviso com {{atendente}} no lugar do nome."), 422, {
      requestId,
      details: parsed.error.flatten().fieldErrors as Record<string, unknown>,
    });
  }
  const lido = await lerSettings(authz.org.orgId);
  if ("error" in lido) return fail("internal_error", lido.error?.message ?? "", 500, { requestId });

  // Cliente admin: a RLS de `organizations` só deixa platform admin escrever.
  const { error } = await createAdminClient()
    .from("organizations")
    .update({ settings: { ...lido.settings, [CHAVE_DO_AVISO]: parsed.data } })
    .eq("id", authz.org.orgId);
  if (error) return fail("internal_error", error.message, 500, { requestId });

  void audit({
    action: "settings.attendant_notice_updated",
    actorUserId: authz.user.id,
    organizationId: authz.org.orgId,
    resourceType: "organization",
    resourceId: authz.org.orgId,
    requestId,
    metadata: parsed.data,
  });

  return ok(parsed.data, { requestId });
}
