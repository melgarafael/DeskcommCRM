"use server";

import { revalidatePath } from "next/cache";

import { audit } from "@/lib/audit";
import { loadAuthUser, mfaEmDivida, resolveActiveOrg } from "@/lib/auth/server";
import { podeAdministrarEmpresa } from "@/lib/auth/pode-administrar-empresa";
import { supportWriteError } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";

/** Some com a faixa dos primeiros passos nesta empresa. A tela continua no menu. */
export async function dispensarGuiaDeInicio(): Promise<{ ok: boolean }> {
  const user = await loadAuthUser();
  if (!user || supportWriteError(user.support)) return { ok: false };
  const org = await resolveActiveOrg(user);
  if (!org || !podeAdministrarEmpresa(user, org) || (await mfaEmDivida())) return { ok: false };

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("organizations")
    .select("settings")
    .eq("id", org.orgId)
    .maybeSingle();
  if (error || !data) return { ok: false };
  const atual = (data.settings ?? {}) as Record<string, unknown>;
  // A mesma trava otimista das outras preferências: não escreve por cima de quem salvou no meio.
  const { data: salva, error: escrita } = await admin
    .from("organizations")
    .update({ settings: { ...atual, guia_de_inicio: { dispensada_em: new Date().toISOString() } } })
    .eq("id", org.orgId)
    .eq("settings", JSON.stringify(atual))
    .select("id")
    .maybeSingle();
  if (escrita || !salva) return { ok: false };
  await audit({
    action: "onboarding.guia_dispensada",
    actorUserId: user.id,
    organizationId: org.orgId,
    resourceType: "organization",
    resourceId: org.orgId,
  });
  revalidatePath("/app", "layout");
  return { ok: true };
}
