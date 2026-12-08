"use server";

import { randomBytes } from "node:crypto";
import { revalidatePath } from "next/cache";
import { audit } from "@/lib/audit";
import { podeAdministrarEmpresa } from "@/lib/auth/pode-administrar-empresa";
import { loadAuthUser, mfaEmDivida, resolveActiveOrg } from "@/lib/auth/server";
import { supportWriteError } from "@/lib/impersonate/support";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { createAdminClient } from "@/lib/supabase/admin";
import { encryptWebhookSecret } from "@/lib/webhooks/secrets";
import { YAMPI_PROVIDER, YAMPI_SUPPORTED_EVENTS } from "@/lib/yampi/config";

export type YampiActionError =
  | "auth_required"
  | "no_active_org"
  | "forbidden"
  | "mfa_required"
  | "invalid_secret"
  | "encryption_unavailable"
  | "not_connected"
  | "db_error";

export type SaveYampiResult =
  | { ok: true; webhookPathToken: string }
  | { ok: false; error: YampiActionError };

export type DisconnectYampiResult =
  | { ok: true }
  | { ok: false; error: YampiActionError };

export async function saveYampiIntegration(input: {
  webhookSecret: string;
  storeAlias?: string;
}): Promise<SaveYampiResult> {
  const user = await loadAuthUser();
  if (!user) return { ok: false, error: "auth_required" };
  if (supportWriteError(user.support)) return { ok: false, error: "forbidden" };

  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) return { ok: false, error: "no_active_org" };
  if (!podeAdministrarEmpresa(user, activeOrg)) return { ok: false, error: "forbidden" };
  if (await mfaEmDivida()) return { ok: false, error: "mfa_required" };

  const secret = input.webhookSecret.trim();
  if (secret.length < 8) {
    return { ok: false, error: "invalid_secret" };
  }

  const admin = createAdminClient();
  if (!(await moduloLigado(admin, "yampi", activeOrg.orgId))) {
    return { ok: false, error: "forbidden" };
  }
  const encryptedSecret = await encryptWebhookSecret(admin, secret);
  if (!encryptedSecret) {
    return { ok: false, error: "encryption_unavailable" };
  }

  const encryptedPlaceholder = await encryptWebhookSecret(admin, "yampi-webhook-only");
  if (!encryptedPlaceholder) {
    return { ok: false, error: "encryption_unavailable" };
  }

  const { data: existing, error: lookupErr } = await admin
    .from("tenant_integrations")
    .select("id, webhook_path_token")
    .eq("organization_id", activeOrg.orgId)
    .eq("provider", YAMPI_PROVIDER)
    .maybeSingle();

  if (lookupErr) return { ok: false, error: "db_error" };

  const storeAlias = input.storeAlias?.trim() || null;
  const nowIso = new Date().toISOString();

  if (existing) {
    const { error: updErr } = await admin
      .from("tenant_integrations")
      .update({
        status: "healthy",
        status_reason: null,
        webhook_secret_encrypted: encryptedSecret,
        store_metadata: storeAlias ? { store_alias: storeAlias } : {},
        scopes: [...YAMPI_SUPPORTED_EVENTS],
        updated_at: nowIso,
      })
      .eq("organization_id", activeOrg.orgId)
      .eq("id", existing.id);

    if (updErr) return { ok: false, error: "db_error" };

    await audit({
      action: "yampi.connected",
      organizationId: activeOrg.orgId,
      actorUserId: user.id,
      resourceType: "tenant_integration",
      resourceId: existing.id,
      metadata: { store_alias: storeAlias, updated: true },
    });

    revalidatePath("/app/integrations/yampi");
    return { ok: true, webhookPathToken: existing.webhook_path_token as string };
  }

  const webhookPathToken = randomBytes(24).toString("hex");
  const { data: inserted, error: insErr } = await admin
    .from("tenant_integrations")
    .insert({
      organization_id: activeOrg.orgId,
      provider: YAMPI_PROVIDER,
      oauth_access_token_encrypted: encryptedPlaceholder,
      webhook_secret_encrypted: encryptedSecret,
      webhook_path_token: webhookPathToken,
      status: "healthy",
      scopes: [...YAMPI_SUPPORTED_EVENTS],
      store_metadata: storeAlias ? { store_alias: storeAlias } : {},
      created_at: nowIso,
      updated_at: nowIso,
    })
    .select("id, webhook_path_token")
    .single();

  if (insErr || !inserted) return { ok: false, error: "db_error" };

  await audit({
    action: "yampi.connected",
    organizationId: activeOrg.orgId,
    actorUserId: user.id,
    resourceType: "tenant_integration",
    resourceId: inserted.id,
    metadata: { store_alias: storeAlias, updated: false },
  });

  revalidatePath("/app/integrations/yampi");
  return { ok: true, webhookPathToken: inserted.webhook_path_token as string };
}

export async function disconnectYampi(): Promise<DisconnectYampiResult> {
  const user = await loadAuthUser();
  if (!user) return { ok: false, error: "auth_required" };
  if (supportWriteError(user.support)) return { ok: false, error: "forbidden" };

  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) return { ok: false, error: "no_active_org" };
  if (!podeAdministrarEmpresa(user, activeOrg)) return { ok: false, error: "forbidden" };
  if (await mfaEmDivida()) return { ok: false, error: "mfa_required" };

  const admin = createAdminClient();
  if (!(await moduloLigado(admin, "yampi", activeOrg.orgId))) {
    return { ok: false, error: "forbidden" };
  }
  const { data: existing, error: lookupErr } = await admin
    .from("tenant_integrations")
    .select("id")
    .eq("organization_id", activeOrg.orgId)
    .eq("provider", YAMPI_PROVIDER)
    .maybeSingle();

  if (lookupErr) return { ok: false, error: "db_error" };
  if (!existing) return { ok: false, error: "not_connected" };

  const { error: updErr } = await admin
    .from("tenant_integrations")
    .update({
      status: "disconnected",
      status_reason: "user_disconnected",
    })
    .eq("organization_id", activeOrg.orgId)
    .eq("id", existing.id);

  if (updErr) return { ok: false, error: "db_error" };

  await audit({
    action: "yampi.disconnected",
    organizationId: activeOrg.orgId,
    actorUserId: user.id,
    resourceType: "tenant_integration",
    resourceId: existing.id,
  });

  revalidatePath("/app/integrations/yampi");
  return { ok: true };
}
