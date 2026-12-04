"use server";

/**
 * GRAVA A TAG QUE A FICHA NOVA RECEBE (doc 436, opção B; ideia do #5441).
 *
 * A opção mora em `organizations.settings.crm.tag_de_contato_novo`. Quem a
 * aplica é o banco, no ramo de INSERT de `fn_upsert_wa_contact` (migration
 * 9611): só a ficha que NASCE depois de ligar recebe a tag, e nenhuma ficha que
 * já existe é tocada. Texto vazio desliga.
 *
 * Piso `manager`, service role e `resolveActiveOrg` pelos mesmos motivos de
 * `definirTagsDeContatoInterno`, a irmã desta na mesma tela (o porquê está no
 * cabeçalho de lá).
 */
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { loadAuthUser, mfaEmDivida, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK } from "@/lib/auth/types";
import { normalizarTag, TAMANHO_MAXIMO_DA_TAG } from "@/lib/contacts/tag-normalizada";
import { supportWriteError } from "@/lib/impersonate/support";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

const entradaSchema = z.object({
  tag: z.string().max(TAMANHO_MAXIMO_DA_TAG),
});

export type ResultadoTagDeContatoNovo =
  | { ok: true; tag: string | null }
  | {
      ok: false;
      error:
        | "validation_failed"
        | "unauthenticated"
        | "forbidden_tenant"
        | "forbidden_role"
        | "mfa_required"
        | "erro_ao_gravar";
    };

export async function definirTagDeContatoNovo(
  input: z.infer<typeof entradaSchema>,
): Promise<ResultadoTagDeContatoNovo> {
  // Server Action é endpoint público: o tipo do parâmetro não chega ao servidor.
  const entrada = entradaSchema.safeParse(input);
  if (!entrada.success) return { ok: false, error: "validation_failed" };

  const user = await loadAuthUser();
  if (!user) return { ok: false, error: "unauthenticated" };
  if (supportWriteError(user.support)) return { ok: false, error: "forbidden_role" };
  const org = await resolveActiveOrg(user);
  if (!org) return { ok: false, error: "forbidden_tenant" };
  // Mesmo piso da tela de Tags.
  if (ROLE_RANK[org.role] < ROLE_RANK.manager) return { ok: false, error: "forbidden_role" };
  if (await mfaEmDivida()) return { ok: false, error: "mfa_required" };

  // A mesma régua que o banco repete ao ler: a tag gravada é a tag aplicada.
  const tag = normalizarTag(entrada.data.tag) || null;

  const admin = createAdminClient();
  const { data: atual, error: erroLeitura } = await admin
    .from("organizations")
    .select("settings")
    .eq("id", org.orgId)
    .maybeSingle();
  if (erroLeitura) {
    logger.error("[tag-de-contato-novo] leitura da organização falhou", {
      organization_id: org.orgId,
      code: erroLeitura.code,
      error: erroLeitura.message,
    });
    return { ok: false, error: "erro_ao_gravar" };
  }

  // `settings` é jsonb compartilhado: ler, mesclar e gravar preserva o que não é nosso.
  // Desligar tira a chave, e o banco volta a ler "ausente".
  const settings = (atual?.settings ?? {}) as Record<string, unknown>;
  const { tag_de_contato_novo: _anterior, ...crm } = (settings.crm ?? {}) as Record<string, unknown>;
  const novo = { ...settings, crm: tag ? { ...crm, tag_de_contato_novo: tag } : crm };

  const { error } = await admin.from("organizations").update({ settings: novo }).eq("id", org.orgId);
  if (error) {
    logger.error("[tag-de-contato-novo] gravação falhou", {
      organization_id: org.orgId,
      code: error.code,
      error: error.message,
    });
    return { ok: false, error: "erro_ao_gravar" };
  }

  await audit({
    action: "crm.tag_de_contato_novo_alterada",
    actorUserId: user.id,
    organizationId: org.orgId,
    resourceType: "organization",
    resourceId: org.orgId,
    metadata: { tag, anterior: typeof _anterior === "string" ? _anterior : null },
  });

  revalidatePath("/app/settings/tags");
  return { ok: true, tag };
}
