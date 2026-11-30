"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { audit } from "@/lib/audit";
import { loadAuthUser, mfaEmDivida, resolveActiveOrg } from "@/lib/auth/server";
import { podeAdministrarEmpresa } from "@/lib/auth/pode-administrar-empresa";
import { ipDoCliente } from "@/lib/http/ip-do-cliente";
import { supportWriteError } from "@/lib/impersonate/support";
import { idDaContaGoogle } from "@/lib/plataformas-de-anuncio/google/metadados-da-campanha";
import { createAdminClient } from "@/lib/supabase/admin";

const entradaSchema = z
  .object({
    google_customer_id: idDaContaGoogle,
    google_login_customer_id: z
      .union([idDaContaGoogle, z.literal("")])
      .nullish()
      .transform((v) => v || null),
    google_action_id: z
      .string()
      .trim()
      .regex(/^\d{1,32}$/),
    enabled: z.boolean(),
  })
  .strict();

export type DestinoVendaGoogleInput = z.input<typeof entradaSchema>;
export type SalvarDestinoVendaResult =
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

/** Uma conta por gravação: pausar preserva a linha e não toca as outras contas. */
export async function salvarDestinosVendaGoogle(
  input: DestinoVendaGoogleInput,
): Promise<SalvarDestinoVendaResult> {
  const parsed = entradaSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "validation_failed" };
  const user = await loadAuthUser();
  if (!user) return { ok: false, error: "unauthenticated" };
  if (supportWriteError(user.support)) return { ok: false, error: "forbidden_role" };
  const org = await resolveActiveOrg(user);
  if (!org) return { ok: false, error: "forbidden_tenant" };
  if (!podeAdministrarEmpresa(user, org)) return { ok: false, error: "forbidden_role" };
  if (await mfaEmDivida()) return { ok: false, error: "mfa_required" };

  const { error } = await createAdminClient()
    .from("google_ads_purchase_destinations")
    .upsert(
      {
        organization_id: org.orgId,
        ...parsed.data,
        updated_by: user.id,
      },
      { onConflict: "organization_id,google_customer_id" },
    );
  if (error) return { ok: false, error: "erro_ao_gravar" };

  const hdrs = await headers();
  await audit({
    action: "google_ads_purchase_destinations.updated",
    actorUserId: user.id,
    organizationId: org.orgId,
    resourceType: "google_ads_purchase_destinations",
    resourceId: null,
    requestId: hdrs.get("x-request-id") ?? undefined,
    ip: ipDoCliente(hdrs) ?? undefined,
    userAgent: hdrs.get("user-agent") ?? undefined,
    metadata: {
      google_customer_id: parsed.data.google_customer_id,
      enabled: parsed.data.enabled,
    },
  });
  revalidatePath("/app/settings/conversoes");
  return { ok: true };
}
