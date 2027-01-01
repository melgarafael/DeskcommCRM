/**
 * PATCH /api/v1/admin/tenants/[id]/modelos — os modelos de IA a mais desta empresa, pagos pela
 * chave da instalação (`lib/ai/modelos-do-plano/regra.ts`). Só o dono da instalação grava.
 */
import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { falhaDaEscritaDePlatformAdmin, requirePlatformAdminEscrita, type PlatformAdminContext } from "@/lib/auth/requirePlatformAdmin";
import { modelosExtras } from "@/lib/ai/modelos-do-plano/regra";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { listaDeModelosSchema } from "@/lib/schemas/cobranca-modelos";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();
  let ctx: PlatformAdminContext;
  try {
    ctx = await requirePlatformAdminEscrita();
  } catch (err) {
    return falhaDaEscritaDePlatformAdmin(err, requestId);
  }
  const admin = createAdminClient();
  if (!(await moduloLigado(admin, "cobranca"))) return fail("not_found", "Not found", 404, { requestId });
  const { id: orgId } = await params;
  if (!z.string().uuid().safeParse(orgId).success) return fail("not_found", "Not found", 404, { requestId });
  const corpo = listaDeModelosSchema.safeParse(await req.json().catch(() => null));
  if (!corpo.success) return fail("validation_failed", "Escolha os modelos da lista.", 422, { requestId, details: corpo.error.flatten() });

  const { data: org, error } = await admin.from("organizations").select("settings").eq("id", orgId).maybeSingle();
  if (error) return fail("internal_error", "Não foi possível salvar.", 500, { requestId });
  if (!org) return fail("not_found", "Not found", 404, { requestId });
  const atual = (org.settings ?? {}) as Record<string, unknown>;
  const para = [...new Set(corpo.data.modelos)].sort();
  // `settings` guarda também a marca, a segurança e o padrão de IA: só grava sobre o que foi lido.
  const { data: salva, error: escrita } = await admin
    .from("organizations")
    .update({ settings: { ...atual, modelos_extras: para } })
    .eq("id", orgId)
    .eq("settings", JSON.stringify(atual))
    .select("id")
    .maybeSingle();
  if (escrita) return fail("internal_error", "Não foi possível salvar.", 500, { requestId });
  if (!salva) return fail("conflict", "A empresa mudou enquanto você editava. Recarregue a página e tente de novo.", 409, { requestId });
  void audit({
    action: "cobranca.modelos_salvos",
    actorUserId: ctx.user.id,
    organizationId: orgId,
    actingAsPlatformAdmin: true,
    bypassedRls: true,
    resourceType: "organization",
    resourceId: orgId,
    requestId,
    metadata: { de: modelosExtras(atual), para },
  });
  return ok({ modelos: para }, { requestId });
}
