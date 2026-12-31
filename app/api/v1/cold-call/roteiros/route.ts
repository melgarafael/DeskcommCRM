import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * PUT /api/v1/cold-call/roteiros — os roteiros do funil de cold call, todos de uma vez.
 *
 * Sem tabela e sem migration: os roteiros moram em `crm_pipelines.settings.cold_call.roteiros`,
 * e o `roteiro` antigo continua espelhando o texto do padrão (ver `lib/cold-call/roteiros.ts`).
 * A lista chega inteira porque é ela que decide a ordem, o padrão e o que foi apagado; um PATCH
 * por roteiro deixaria a tela e o banco divergirem no meio de duas chamadas.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";

import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { funilDoColdCall } from "@/lib/cold-call/funil";
import { seColdCallDesligado } from "@/lib/cold-call/modulo";
import { comRoteiros, roteiroDaLigacao, roteirosDoFunil, roteirosPayloadSchema } from "@/lib/cold-call/roteiros";
import { traduzir } from "@/lib/i18n/dicionario";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export async function PUT(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "crm_pipelines" });
  if (!authz.ok) return authz.response;
  const desligado = await seColdCallDesligado(requestId);
  if (desligado) return desligado;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const orgId = authz.org.orgId;

  const lido = roteirosPayloadSchema.safeParse(await req.json().catch(() => null));
  if (!lido.success) {
    return fail("unprocessable_entity", t("Confira os roteiros: nome e texto em todos, e um padrão que exista na lista."), 422, {
      requestId,
    });
  }

  const supabase = await createClient();
  try {
    const achado = await funilDoColdCall(supabase, orgId);
    if (!achado) return fail("not_found", t("O funil de cold call ainda não foi criado."), 404, { requestId });

    const settings = comRoteiros(achado.funil.settings, lido.data);
    const { error } = await supabase
      .from("crm_pipelines")
      .update({ settings: settings as never })
      .eq("id", achado.funil.id)
      .eq("organization_id", orgId);
    if (error) throw new Error(error.message);

    void audit({
      action: "cold_call.scripts_updated",
      actorUserId: authz.user.id,
      organizationId: orgId,
      resourceType: "crm_pipeline",
      resourceId: achado.funil.id,
      requestId,
      metadata: { roteiros: lido.data.roteiros.length, roteiro_padrao_id: lido.data.roteiro_padrao_id },
    });

    const salvos = roteirosDoFunil(settings);
    return ok({ roteiros: salvos.roteiros, roteiro_padrao_id: salvos.padraoId, roteiro: roteiroDaLigacao(salvos, null)?.texto ?? "" }, { requestId });
  } catch (err) {
    return fail("internal_error", (err as Error).message, 500, { requestId });
  }
}
