import { assistenteHabilitado } from "@/lib/assistente-gerencial/studio/modulo";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { alterarSchema, alterarTipoDeAgendamento } from "@/lib/agenda/tipos-de-agendamento";
import { fail as falhaDeEntrada, ok } from "@/lib/api/wrappers";
import { falhaDoAssistente } from "@/lib/assistente-gerencial/falha";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";

const confirmacao = z.strictObject({
  organizacao_da_proposta: z.uuid(),
  tipo_id: z.uuid(),
  responsavel_id: z.uuid(),
});

export async function POST(req: Request) {
  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  const entrada = confirmacao.safeParse(await req.json().catch(() => null));
  if (!entrada.success)
    return falhaDeEntrada("validation_failed", "Confira o tipo e o responsável.", 422, { requestId });
  const suporte = await requireSupportWrite();
  if (suporte) return suporte;
  const authz = await requireRole("manager", { requestId, resource: "calendar_event_types" });
  if (!authz.ok) return authz.response;
  const fail = falhaDoAssistente(authz.user.idioma);
  if (!(await assistenteHabilitado(authz.org.orgId)))
    return fail("not_found", "O assistente está desligado nesta empresa.", 404, { requestId });
  const orgId = authz.org.orgId;
  const { tipo_id, responsavel_id } = entrada.data;
  if (entrada.data.organizacao_da_proposta !== orgId)
    return fail("state_conflict", "A organização mudou. Consulte a agenda novamente.", 409, {
      requestId,
    });
  const db = createAdminClient();
  const membro = await db
    .from("user_organizations")
    .select("user_id")
    .eq("organization_id", orgId)
    .eq("user_id", responsavel_id)
    .is("revoked_at", null)
    .maybeSingle();
  if (membro.error)
    return fail("internal_error", "Não foi possível conferir a equipe.", 500, { requestId });
  if (!membro.data)
    return fail("validation_failed", "Escolha um membro ativo da organização.", 422, { requestId });

  const salvo = await alterarTipoDeAgendamento(
    db,
    {
      organizationId: orgId,
      actor: { type: "user", id: authz.user.id },
      apiTokenId: null,
    },
    alterarSchema.parse({ id: tipo_id, default_owner_user_id: responsavel_id }),
    "ativo_sem_responsavel",
  );
  if (!salvo.ok) {
    if (salvo.code === "not_found")
      return fail("state_conflict", "O cadastro mudou. Consulte a agenda novamente.", 409, {
        requestId,
      });
    return fail(salvo.code, "Não foi possível salvar o responsável.", salvo.status, { requestId });
  }
  const releitura = await db
    .from("calendar_event_types")
    .select("default_owner_user_id")
    .eq("organization_id", orgId)
    .eq("id", tipo_id)
    .maybeSingle();
  return ok(
    { confirmado: !releitura.error && releitura.data?.default_owner_user_id === responsavel_id },
    { requestId },
  );
}
