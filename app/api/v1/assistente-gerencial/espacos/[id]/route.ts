import { resultadoSimples } from "@/lib/assistente-gerencial/resultado-do-pedido";
import { lerCorpoComTeto } from "@/lib/api/corpo-com-teto";
import { falhaDoAssistente } from "@/lib/assistente-gerencial/falha";
import { audit } from "@/lib/audit";
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { ok } from "@/lib/api/wrappers";
import { createAdminClient } from "@/lib/supabase/admin";
import { espacoStudioSchema } from "@/lib/assistente-gerencial/studio/espaco-salvo";
import { assistenteHabilitado } from "@/lib/assistente-gerencial/habilitado";
import { proximaVersaoDoRascunho } from "@/lib/visual/versao-do-rascunho";

type Context = { params: Promise<{ id: string }> };
export async function PUT(req: NextRequest, { params }: Context) {
  const requestId = randomUUID();
  const denied = await requireSupportWrite();
  if (denied) return denied;
  const auth = await requireRole("manager", { requestId, resource: "metrics" });
  if (!auth.ok) return auth.response;
  const fail = falhaDoAssistente(auth.user.idioma);
  if (
    req.headers.get("X-Editor-Org") !== auth.org.orgId ||
    req.headers.get("X-Editor-User") !== auth.user.id
  )
    return fail("conflict", "A organização mudou. Reabra a tela.", 409, { requestId });
  if (!(await assistenteHabilitado(auth.org.orgId)))
    return fail("not_found", "O assistente está desligado nesta empresa.", 404, { requestId });
  const { id } = await params;
  if (!z.uuid().safeParse(id).success)
    return fail("validation_failed", "ID inválido.", 422, { requestId });
  const corpo = await lerCorpoComTeto(req, 750_000, { requestId, idioma: auth.user.idioma });
  if (!corpo.ok) return corpo.response;
  const parsed = espacoStudioSchema
    .extend({ versao_esperada: z.iso.datetime({ offset: true }) })
    .safeParse(await corpo.corpo.json().catch(() => null));
  if (!parsed.success) return fail("validation_failed", "Espaço inválido.", 422, { requestId });
  const { versao_esperada, ...espaco } = parsed.data;
  const proximaVersao = proximaVersaoDoRascunho(versao_esperada);
  const db = createAdminClient();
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
    ? ok(data, { requestId, meta: resultadoSimples("aceito") })
    : fail(
        "studio_conflict",
        "O espaço foi alterado ou removido. Abra outra aba para comparar antes de salvar.",
        409,
        { requestId },
      );
}

export async function DELETE(req: NextRequest, { params }: Context) {
  const requestId = randomUUID();
  const denied = await requireSupportWrite();
  if (denied) return denied;
  const auth = await requireRole("manager", { requestId, resource: "metrics" });
  if (!auth.ok) return auth.response;
  const fail = falhaDoAssistente(auth.user.idioma);
  if (
    req.headers.get("X-Editor-Org") !== auth.org.orgId ||
    req.headers.get("X-Editor-User") !== auth.user.id
  )
    return fail("conflict", "A organização mudou. Reabra a tela.", 409, { requestId });
  if (!(await assistenteHabilitado(auth.org.orgId)))
    return fail("not_found", "O assistente está desligado nesta empresa.", 404, { requestId });
  const { id } = await params;
  if (!z.uuid().safeParse(id).success)
    return fail("validation_failed", "ID inválido.", 422, { requestId });
  const versao = z.iso.datetime({ offset: true }).safeParse(req.headers.get("X-Draft-Version"));
  if (!versao.success) return fail("validation_failed", "Espaço inválido.", 422, { requestId });
  const db = createAdminClient();
  const { data, error } = await db
    .from("studio_spaces")
    .delete()
    .eq("updated_at", versao.data)
    .eq("organization_id", auth.org.orgId)
    .eq("id", id)
    .select("id")
    .maybeSingle();
  if (error)
    return fail("studio_delete_failed", "Não foi possível excluir o espaço.", 503, { requestId });
  if (!data)
    return fail(
      "studio_conflict",
      "O espaço foi alterado ou removido. Abra outra aba para comparar antes de salvar.",
      409,
      { requestId },
    );
  // A limpeza do histórico é feita pela chave estrangeira na mesma transação da exclusão.
  void audit({
    action: "studio.space_deleted",
    actorUserId: auth.user.id,
    organizationId: auth.org.orgId,
    resourceType: "studio_spaces",
    resourceId: id,
    requestId,
  });
  return ok({ id }, { requestId, meta: resultadoSimples("aceito") });
}
