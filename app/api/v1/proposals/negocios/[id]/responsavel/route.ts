import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { traduzir } from "@/lib/i18n/dicionario";
import { sePropostasDesligadas } from "@/lib/propostas/porta";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const id = z.string().uuid().safeParse((await ctx.params).id);
  if (!id.success) return fail("validation_failed", "Negócio inválido.", 422, { requestId });
  const authz = await requireRole("agent", { requestId, resource: "crm_proposals" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const desligada = await sePropostasDesligadas(authz.org.orgId, requestId);
  if (desligada) return desligada;

  // A sessão determina se este negócio é visível; o serviço consulta apenas a
  // presença do telefone do responsável, sem devolver o número à tela.
  const db = await createClient();
  const { data: lead, error } = await db.from("crm_leads")
    .select("owner_user_id").eq("organization_id", authz.org.orgId).eq("id", id.data).maybeSingle();
  if (error) return fail("internal_error", t("Não foi possível verificar o responsável."), 500, { requestId });
  if (!lead) return fail("not_found", t("Negócio não encontrado."), 404, { requestId });
  if (!lead.owner_user_id) return ok({ situacao: "sem_responsavel" }, { requestId });
  const { data: membro, error: erroMembro } = await createAdminClient().from("user_organizations")
    .select("whatsapp_e164").eq("organization_id", authz.org.orgId).eq("user_id", lead.owner_user_id).maybeSingle();
  if (erroMembro) return fail("internal_error", t("Não foi possível verificar o responsável."), 500, { requestId });
  return ok({ situacao: typeof membro?.whatsapp_e164 === "string" && membro.whatsapp_e164.trim() ? "ok" : "sem_telefone" }, { requestId });
}
