"use server";

/**
 * Liga e desliga a leitura das conversas conduzidas pela equipe (#5348).
 *
 * A chave mora em `organizations.settings.nota_da_equipe.enabled`. O padrão é
 * DESLIGADO: a leitura gasta IA e manda a conversa da equipe para o provedor,
 * então cada empresa escolhe ligar pela tela de Automações. A rotina só lê a
 * empresa quando esta chave é o booleano `true`; ausência ou erro desliga.
 *
 * ⚠️ SERVICE ROLE COM `organization_id` DE FONTE CONFIÁVEL, como
 * `definirAiDecideDaEmpresa`: o id vem de `resolveActiveOrg`, nunca de
 * argumento. `settings` é jsonb compartilhado: ler, mesclar nos dois níveis e
 * gravar preserva `branding`, `conversions`, `llm` e o resto.
 */
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { loadAuthUser, mfaEmDivida, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK } from "@/lib/auth/types";
import { supportWriteError } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";

const CHAVE_DA_NOTA_DA_EQUIPE = "nota_da_equipe";

export type ResultadoInterruptorNotaDaEquipe =
  | { ok: true }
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

export async function definirNotaDaEquipeDaEmpresa(
  ligar: boolean,
): Promise<ResultadoInterruptorNotaDaEquipe> {
  // Server Action é endpoint público: o tipo do parâmetro não chega ao servidor.
  const entrada = z.boolean().safeParse(ligar);
  if (!entrada.success) return { ok: false, error: "validation_failed" };

  const user = await loadAuthUser();
  if (!user) return { ok: false, error: "unauthenticated" };
  if (supportWriteError(user.support)) return { ok: false, error: "forbidden_role" };
  const org = await resolveActiveOrg(user);
  if (!org) return { ok: false, error: "forbidden_tenant" };
  // Mesmo gate da tela de Automações: manager+ decide se a empresa gasta IA.
  if (ROLE_RANK[org.role] < ROLE_RANK.manager) return { ok: false, error: "forbidden_role" };
  if (await mfaEmDivida()) return { ok: false, error: "mfa_required" };

  const admin = createAdminClient();
  const { data: atual, error: erroLeitura } = await admin
    .from("organizations")
    .select("settings")
    .eq("id", org.orgId)
    .maybeSingle();
  if (erroLeitura) return { ok: false, error: "erro_ao_gravar" };

  const settings = (atual?.settings ?? {}) as Record<string, unknown>;
  const bloco = (settings[CHAVE_DA_NOTA_DA_EQUIPE] ?? {}) as Record<string, unknown>;
  const novo = { ...settings, [CHAVE_DA_NOTA_DA_EQUIPE]: { ...bloco, enabled: entrada.data } };

  const { error } = await admin
    .from("organizations")
    .update({ settings: novo })
    .eq("id", org.orgId);
  if (error) return { ok: false, error: "erro_ao_gravar" };

  await audit({
    action: "settings.nota_da_equipe_updated",
    actorUserId: user.id,
    organizationId: org.orgId,
    resourceType: "organization",
    resourceId: org.orgId,
    metadata: { ligado: entrada.data },
  });

  revalidatePath("/app/settings/automacoes");
  return { ok: true };
}
