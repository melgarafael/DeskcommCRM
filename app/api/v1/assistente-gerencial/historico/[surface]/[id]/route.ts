import { falhaDoAssistente } from "@/lib/assistente-gerencial/falha";
import { audit } from "@/lib/audit";
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { ok } from "@/lib/api/wrappers";
import { createClient } from "@/lib/supabase/server";
import { historicoTemporarioCanvas, mensagensDoAssistenteSchema } from "@/lib/assistente-gerencial/mensagens";
import { assistenteHabilitado } from "@/lib/assistente-gerencial/studio/modulo";

const surfaceSchema = z.enum(["studio", "followup", "automation"]);
const mensagensSchema = z.array(mensagensDoAssistenteSchema.element).max(48);
type Context = { params: Promise<{ surface: string; id: string }> };

type HistoricoContexto =
  | { response: Response }
  | {
      db: Awaited<ReturnType<typeof createClient>>;
      orgId: string;
      userId: string;
      idioma: string;
      surface: z.infer<typeof surfaceSchema>;
      id: string;
      requestId: string;
    };
async function contexto(_req: NextRequest, params: Context["params"]): Promise<HistoricoContexto> {
  const requestId = randomUUID();
  const auth = await requireRole("manager", { requestId, resource: "metrics" });
  if (!auth.ok) return { response: auth.response };
  const fail = falhaDoAssistente(auth.user.idioma);
  const { surface, id } = await params;
  const kind = surfaceSchema.safeParse(surface);
  if (!kind.success || !z.uuid().safeParse(id).success)
    return { response: fail("validation_failed", "Histórico inválido.", 422, { requestId }) };
  if (!(await assistenteHabilitado(auth.org.orgId)))
    return { response: fail("not_found", "O assistente está desligado nesta empresa.", 404, { requestId }) };
  const db = await createClient();
  const tabela =
    kind.data === "studio"
      ? "studio_spaces"
      : kind.data === "followup"
        ? "followup_flow_pointers"
        : "automation_rules";
  let query = db.from(tabela).select("id").eq("id", id).eq("organization_id", auth.org.orgId);
  if (kind.data === "followup") query = query.neq("surface", "atendimento");
  const { data, error } = await query.maybeSingle();
  if (error)
    return {
      response: fail("history_unavailable", "Não foi possível verificar o recurso.", 503, {
        requestId,
      }),
    };
  if (!data)
    return {
      response: fail("not_found", "Recurso não encontrado nesta empresa.", 404, { requestId }),
    };
  return {
    db,
    idioma: auth.user.idioma,
    orgId: auth.org.orgId,
    userId: auth.user.id,
    surface: kind.data,
    id,
    requestId,
  };
}

export async function GET(req: NextRequest, { params }: Context) {
  const ctx = await contexto(req, params);
  if ("response" in ctx) return ctx.response;
  const fail = falhaDoAssistente(ctx.idioma);
  const { db, orgId, surface, id, requestId } = ctx;
  const { data, error } = await db
    .from("canvas_ai_histories")
    .select("messages,expires_at")
    .eq("organization_id", orgId)
    .eq("surface", surface)
    .eq("resource_id", id)
    .maybeSingle();
  if (error)
    return fail("history_unavailable", "Não foi possível carregar a conversa.", 503, { requestId });
  if (data && Date.parse(data.expires_at) <= Date.now()) {
    return ok({ messages: [], expires_at: null }, { requestId });
  }
  return ok(
    { messages: data?.messages ?? [], expires_at: data?.expires_at ?? null },
    { requestId },
  );
}

export async function PUT(req: NextRequest, { params }: Context) {
  const denied = await requireSupportWrite();
  if (denied) return denied;
  const ctx = await contexto(req, params);
  if ("response" in ctx) return ctx.response;
  const fail = falhaDoAssistente(ctx.idioma);
  const { db, orgId, surface, id, requestId } = ctx;
  const parsed = mensagensSchema.safeParse((await req.json().catch(() => null))?.messages);
  if (!parsed.success) return fail("validation_failed", "Mensagens inválidas.", 422, { requestId });
  const { data, error } = await db.rpc("fn_salvar_historico_canvas", {
    p_organization_id: orgId,
    p_surface: surface,
    p_resource_id: id,
    p_messages: historicoTemporarioCanvas(parsed.data),
  });
  if (error || !data)
    return fail("history_unavailable", "Não foi possível salvar a conversa.", 503, { requestId });
  void audit({
    action: "assistant.history_saved",
    actorUserId: ctx.userId,
    organizationId: orgId,
    resourceType: "canvas_ai_histories",
    resourceId: id,
    metadata: { surface },
    requestId,
  });
  return ok({ expires_at: data }, { requestId });
}

export async function DELETE(req: NextRequest, { params }: Context) {
  const denied = await requireSupportWrite();
  if (denied) return denied;
  const ctx = await contexto(req, params);
  if ("response" in ctx) return ctx.response;
  const fail = falhaDoAssistente(ctx.idioma);
  const { db, orgId, surface, id, requestId } = ctx;
  const { error } = await db
    .from("canvas_ai_histories")
    .delete()
    .eq("organization_id", orgId)
    .eq("surface", surface)
    .eq("resource_id", id);
  if (!error)
    void audit({
      action: "assistant.history_cleared",
      actorUserId: ctx.userId,
      organizationId: orgId,
      resourceType: "canvas_ai_histories",
      resourceId: id,
      metadata: { surface },
      requestId,
    });
  return error
    ? fail("history_unavailable", "Não foi possível limpar a conversa.", 503, { requestId })
    : ok({ cleared: true }, { requestId });
}
