/**
 * PATCH  /api/v1/settings/close-reasons/[id] — renomeia, ativa/desativa ou
 *        reordena um motivo (manager+).
 * DELETE /api/v1/settings/close-reasons/[id] — apaga um motivo NUNCA usado
 *        (manager+). Motivo usado responde 409: desative em vez de apagar, para
 *        o histórico de encerramentos não perder a explicação.
 *
 * Migration 9591. Org do cookie, filtrada à mão (admin client).
 */
import { requireSupportWrite } from "@/lib/impersonate/support";
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { COLUNAS_DO_MOTIVO, motivoPatchSchema } from "@/lib/atendimento/motivos-de-encerramento";
import { requireRole } from "@/lib/auth/require-role";
import { traduzir } from "@/lib/i18n/dicionario";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function PATCH(req: NextRequest, ctx: Ctx): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "conversation_close_reasons" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const { id } = await ctx.params;
  if (!UUID.test(id)) return fail("not_found", t("Motivo não encontrado."), 404, { requestId });

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return fail("validation_failed", t("Corpo inválido."), 422, { requestId });
  }
  const parsed = motivoPatchSchema.safeParse(body);
  if (!parsed.success) {
    return fail("validation_failed", t("Dados do motivo inválidos."), 422, { requestId });
  }

  const admin = createAdminClient();
  const { data: row, error } = await admin
    .from("conversation_close_reasons")
    .update({ ...parsed.data, updated_at: new Date().toISOString() })
    .eq("organization_id", authz.org.orgId)
    .eq("id", id)
    .select(COLUNAS_DO_MOTIVO)
    .maybeSingle();
  if (error) {
    if (error.code === "23505") {
      return fail("close_reason_name_taken", t("Já existe um motivo com este nome."), 409, {
        requestId,
      });
    }
    return fail("internal_error", error.message, 500, { requestId });
  }
  if (!row) return fail("not_found", t("Motivo não encontrado."), 404, { requestId });

  void audit({
    action: "conversation.close_reason_updated",
    actorUserId: authz.user.id,
    organizationId: authz.org.orgId,
    resourceType: "conversation_close_reasons",
    resourceId: id,
    requestId,
    bypassedRls: true,
    metadata: { fields_changed: Object.keys(parsed.data), is_active: row.is_active },
  });

  return ok(row, { requestId });
}

export async function DELETE(_req: NextRequest, ctx: Ctx): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "conversation_close_reasons" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const { id } = await ctx.params;
  if (!UUID.test(id)) return fail("not_found", t("Motivo não encontrado."), 404, { requestId });

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("conversation_close_reasons")
    .delete()
    .eq("organization_id", authz.org.orgId)
    .eq("id", id)
    .select("id, name");
  if (error) {
    // 23503: a FK de `conversation_close_records` segura o motivo já usado.
    if (error.code === "23503") {
      return fail(
        "close_reason_in_use",
        t("Este motivo já foi usado em encerramentos. Desative-o em vez de apagar."),
        409,
        { requestId },
      );
    }
    return fail("internal_error", error.message, 500, { requestId });
  }
  const apagado = (data ?? [])[0] as { id: string; name: string } | undefined;
  if (!apagado) return fail("not_found", t("Motivo não encontrado."), 404, { requestId });

  void audit({
    action: "conversation.close_reason_deleted",
    actorUserId: authz.user.id,
    organizationId: authz.org.orgId,
    resourceType: "conversation_close_reasons",
    resourceId: id,
    requestId,
    bypassedRls: true,
    metadata: { name: apagado.name },
  });

  return ok({ id }, { requestId });
}
