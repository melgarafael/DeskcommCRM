import { falhaDoAssistente } from "@/lib/assistente-gerencial/falha";
import { audit } from "@/lib/audit";
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { ok } from "@/lib/api/wrappers";
import { createClient } from "@/lib/supabase/server";
import { espacoStudioSchema } from "@/lib/assistente-gerencial/studio/espaco-salvo";
import { assistenteHabilitado } from "@/lib/assistente-gerencial/studio/modulo";
import { proximaVersaoDoRascunho } from "@/lib/visual/versao-do-rascunho";

type Context = { params: Promise<{ id: string }> };
export async function GET(_req: NextRequest, { params }: Context) {
  const requestId = randomUUID();
  const auth = await requireRole("manager", { requestId, resource: "metrics" });
  if (!auth.ok) return auth.response;
  const fail = falhaDoAssistente(auth.user.idioma);
  if (!(await assistenteHabilitado(auth.org.orgId)))
    return fail("not_found", "O assistente está desligado nesta empresa.", 404, { requestId });
  const { id } = await params;
  if (!z.uuid().safeParse(id).success)
    return fail("validation_failed", "ID inválido.", 422, { requestId });
  const db = await createClient();
  const { data, error } = await db
    .from("studio_spaces")
    .select("id,name,graph,viewport,connection_style,created_at,updated_at")
    .eq("organization_id", auth.org.orgId)
    .eq("id", id)
    .maybeSingle();
  if (error)
    return fail("studio_unavailable", "Não foi possível abrir o espaço.", 503, { requestId });
  return data
    ? ok(data, { requestId })
    : fail("not_found", "Espaço não encontrado.", 404, { requestId });
}

export async function PUT(req: NextRequest, { params }: Context) {
  const requestId = randomUUID();
  const denied = await requireSupportWrite();
  if (denied) return denied;
  const auth = await requireRole("manager", { requestId, resource: "metrics" });
  if (!auth.ok) return auth.response;
  const fail = falhaDoAssistente(auth.user.idioma);
  if (!(await assistenteHabilitado(auth.org.orgId)))
    return fail("not_found", "O assistente está desligado nesta empresa.", 404, { requestId });
  const { id } = await params;
  if (!z.uuid().safeParse(id).success)
    return fail("validation_failed", "ID inválido.", 422, { requestId });
  const parsed = espacoStudioSchema.extend({ versao_esperada: z.iso.datetime({ offset: true }) }).safeParse(await req.json().catch(() => null));
  if (!parsed.success) return fail("validation_failed", "Espaço inválido.", 422, { requestId });
  const { versao_esperada, ...espaco } = parsed.data;
  const proximaVersao = proximaVersaoDoRascunho(versao_esperada);
  const db = await createClient();
  const { data, error } = await db
    .from("studio_spaces")
    .update({ ...espaco, updated_at: proximaVersao })
    .eq("organization_id", auth.org.orgId)
    .eq("id", id)
    .eq("updated_at", versao_esperada)
    .select("id,name,created_at,updated_at")
    .maybeSingle();
  if (error)
    return fail("studio_save_failed", "Não foi possível salvar o espaço.", 503, { requestId });
  if (data)
    void audit({
      action: "studio.space_updated",
      metadata: { nos: espaco.graph.nodes.length, conexoes: espaco.graph.edges.length },
      actorUserId: auth.user.id,
      organizationId: auth.org.orgId,
      resourceType: "studio_spaces",
      resourceId: id,
      requestId,
    });
  return data
    ? ok(data, { requestId })
    : fail("studio_conflict", "O espaço foi alterado ou removido. Abra outra aba para comparar antes de salvar.", 409, { requestId });
}

export async function DELETE(_req: NextRequest, { params }: Context) {
  const requestId = randomUUID();
  const denied = await requireSupportWrite();
  if (denied) return denied;
  const auth = await requireRole("manager", { requestId, resource: "metrics" });
  if (!auth.ok) return auth.response;
  const fail = falhaDoAssistente(auth.user.idioma);
  if (!(await assistenteHabilitado(auth.org.orgId)))
    return fail("not_found", "O assistente está desligado nesta empresa.", 404, { requestId });
  const { id } = await params;
  if (!z.uuid().safeParse(id).success)
    return fail("validation_failed", "ID inválido.", 422, { requestId });
  const db = await createClient();
  const { data, error } = await db
    .from("studio_spaces")
    .delete()
    .eq("organization_id", auth.org.orgId)
    .eq("id", id)
    .select("id")
    .maybeSingle();
  if (error)
    return fail("studio_delete_failed", "Não foi possível excluir o espaço.", 503, { requestId });
  if (!data) return fail("not_found", "Espaço não encontrado.", 404, { requestId });
  // A limpeza do histórico é feita pelo trigger na mesma transação da exclusão.
  void audit({
    action: "studio.space_deleted",
    actorUserId: auth.user.id,
    organizationId: auth.org.orgId,
    resourceType: "studio_spaces",
    resourceId: id,
    requestId,
  });
  return ok({ id }, { requestId });
}
