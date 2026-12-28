import "server-only";
import { tenantSchema } from "@/lib/schemas/settings";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { loadAuthUser, mfaEmDivida, resolveActiveOrg } from "@/lib/auth/server";
import { podeAdministrarEmpresa } from "@/lib/auth/pode-administrar-empresa";
import { supportWriteError } from "@/lib/impersonate/support";
import { invalidarOrg } from "@/lib/auth/cache-curto";
import { audit } from "@/lib/audit";
import { logger } from "@/lib/logger";
import { Impedimento, mudou } from "../catalogo/preparar-plano";
import type { Sessao } from "./acesso";
import { fusoValido } from "./schema";
const dados = tenantSchema.pick({ display_name: true, timezone: true, locale: true }).strict();
export async function lerCadastro(c: Sessao) {
  const db = await createClient();
  const { data, error } = await db
    .from("organizations")
    .select("display_name,timezone,locale")
    .eq("id", c.org)
    .single();
  const atual = dados.safeParse(data);
  if (error || !atual.success) throw new Impedimento("Confira o cadastro da empresa pela tela.");
  const d = atual.data;
  return {
    d: d as Record<string, unknown>,
    executar: async (corpo: Record<string, unknown>) => {
      const user = await loadAuthUser();
      if (!user || user.id !== c.usuario || supportWriteError(user.support)) return false;
      const org = await resolveActiveOrg(user);
      if (
        !org ||
        org.orgId !== c.org ||
        !podeAdministrarEmpresa(user, org) ||
        (await mfaEmDivida())
      )
        return false;
      const novo = dados.parse(corpo);
      if (!fusoValido(novo.timezone)) return false;
      // A tela completa também grava os dados fiscais e de retenção. Este formulário
      // só tem três campos e usa os três valores revisados como condição da escrita.
      const admin = createAdminClient();
      const gravado = await admin
        .from("organizations")
        .update(novo)
        .eq("id", c.org)
        .eq("display_name", d.display_name)
        .eq("timezone", d.timezone)
        .eq("locale", d.locale)
        .select("id")
        .maybeSingle();
      if (gravado.error) return false;
      if (!gravado.data) throw new Impedimento(mudou);
      invalidarOrg(c.org);
      const alterados = (Object.keys(novo) as (keyof typeof novo)[]).filter(
        (k) => novo[k] !== d[k],
      );
      await audit({
        action: "org.updated",
        actorUserId: c.usuario,
        organizationId: c.org,
        resourceType: "organization",
        resourceId: gravado.data.id,
        requestId: c.requestId,
        metadata: { fields_changed: alterados },
      });
      const evento = await admin.rpc("emit_event", {
        p_event_type: "org.updated",
        p_entity_kind: "organization",
        p_entity_id: c.org,
        p_payload: { organization_id: c.org },
        p_metadata: { request_id: c.requestId },
        p_organization_id: c.org,
      });
      if (evento.error)
        logger.warn("assistant_org_event_failed", {
          organization_id: c.org,
          request_id: c.requestId,
          code: evento.error.code,
        });
      return true;
    },
  };
}
