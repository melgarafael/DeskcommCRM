import { lerPoliticaAssistente } from "@/lib/instalacao/politica-assistente";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { traduzir } from "@/lib/i18n/dicionario";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const patchSchema = z.strictObject({ enabled: z.boolean(), organizacao_da_aba: z.uuid() });

export async function PATCH(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("admin", { requestId, resource: "organizations" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const orgId = authz.org.orgId;

  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return fail("validation_failed", t("Campos inválidos."), 422, { requestId });

  // Admin client: a RLS de `organizations` só deixa platform admin escrever, e o
  // cliente de sessão casaria zero linhas dizendo sucesso (issue #144).
  const db = createAdminClient();
  if (parsed.data.organizacao_da_aba !== orgId)
    return fail("conflict", t("A organização mudou. Reabra a tela."), 409, { requestId });
  if (!(await moduloLigado(db, "studio", orgId)))
    return fail("not_found", t("O módulo não está instalado."), 404, { requestId });
  const ativacao = await lerPoliticaAssistente(db);
  if (!ativacao) return fail("internal_error", t("Falha ao salvar."), 500, { requestId });
  if (ativacao.politica !== "individual")
    return fail("conflict", t("A ativação é definida pela administração da instalação."), 409, { requestId });
  const { enabled } = parsed.data;
  // A função escreve só a chave da empresa e devolve o valor relido do registro.
  const salvo = await db.rpc("fn_studio_configurar_empresa", {
    p_organization_id: orgId,
    p_enabled: enabled,
  });
  if (salvo.error) return fail("internal_error", t("Falha ao salvar."), 500, { requestId });
  if (salvo.data === null) {
    return fail(
      "conflict",
      t("A configuração mudou. Recarregue a página e tente novamente."),
      409,
      { requestId },
    );
  }
  if (salvo.data !== enabled)
    return fail("internal_error", t("Falha ao salvar."), 500, { requestId });
  void audit({
    action: "assistant.enabled_changed",
    actorUserId: authz.user.id,
    organizationId: orgId,
    resourceType: "organization",
    resourceId: orgId,
    requestId,
    metadata: { enabled },
  });
  return ok({ enabled: salvo.data }, { requestId });
}
