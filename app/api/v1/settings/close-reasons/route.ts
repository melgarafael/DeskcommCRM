/**
 * GET  /api/v1/settings/close-reasons — motivos de encerramento da organização
 *      (agent+: quem encerra precisa da lista). `?ativos=1` traz só os ativos.
 * POST /api/v1/settings/close-reasons — cria um motivo (manager+).
 *
 * Migration 9591. Org sempre de fonte confiável (cookie da sessão), nunca do
 * corpo. A escrita é pelo admin client com `organization_id` explícito: a tabela
 * não tem policy de escrita para `authenticated`, por desenho (mesmo padrão dos
 * setores).
 */
import { requireSupportWrite } from "@/lib/impersonate/support";
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { COLUNAS_DO_MOTIVO, motivoCreateSchema } from "@/lib/atendimento/motivos-de-encerramento";
import { requireRole } from "@/lib/auth/require-role";
import { traduzir } from "@/lib/i18n/dicionario";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("agent", { requestId, resource: "conversation_close_reasons" });
  if (!authz.ok) return authz.response;

  const soAtivos = req.nextUrl.searchParams.get("ativos") === "1";
  const supabase = await createClient();
  let consulta = supabase
    .from("conversation_close_reasons")
    .select(COLUNAS_DO_MOTIVO)
    .eq("organization_id", authz.org.orgId)
    .order("sort_order", { ascending: true })
    .order("name", { ascending: true });
  if (soAtivos) consulta = consulta.eq("is_active", true);
  const { data, error } = await consulta;
  if (error) return fail("internal_error", error.message, 500, { requestId });
  return ok(data ?? [], { requestId });
}

export async function POST(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "conversation_close_reasons" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return fail("validation_failed", t("Corpo inválido."), 422, { requestId });
  }
  const parsed = motivoCreateSchema.safeParse(body);
  if (!parsed.success) {
    return fail("validation_failed", t("Informe o nome do motivo (até 60 caracteres)."), 422, {
      requestId,
    });
  }

  const admin = createAdminClient();
  const { data: row, error } = await admin
    .from("conversation_close_reasons")
    .insert({
      organization_id: authz.org.orgId,
      name: parsed.data.name,
      ...(parsed.data.sort_order !== undefined ? { sort_order: parsed.data.sort_order } : {}),
    })
    .select(COLUNAS_DO_MOTIVO)
    .single();
  if (error) {
    if (error.code === "23505") {
      return fail("close_reason_name_taken", t("Já existe um motivo com este nome."), 409, {
        requestId,
      });
    }
    return fail("internal_error", error.message, 500, { requestId });
  }

  void audit({
    action: "conversation.close_reason_created",
    actorUserId: authz.user.id,
    organizationId: authz.org.orgId,
    resourceType: "conversation_close_reasons",
    resourceId: row.id,
    requestId,
    bypassedRls: true,
    metadata: { name: row.name },
  });

  return ok(row, { requestId, status: 201 });
}
