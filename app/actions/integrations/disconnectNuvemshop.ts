"use server";

/**
 * Server Action: mark the active org's Nuvemshop integration as disconnected.
 *
 * Flips `status='disconnected'`, wipes the stored tokens and audits. Before
 * the wipe, the webhooks this connection registered on the store are removed
 * (best-effort — #7070): with the token gone nobody could take them down, and
 * reconnecting registers them again. The wipe itself mirrors `store/redact`:
 * the column is NOT NULL, so it keeps the empty bytea (`"\x"`).
 *
 * The wipe only lands on the connection read at the start: if the store was
 * reconnected meanwhile, the new token stays and the caller gets `reconnected`.
 */

import { supportWriteError } from "@/lib/impersonate/support";
import { revalidatePath } from "next/cache";
import { audit } from "@/lib/audit";
import { loadAuthUser, mfaEmDivida, resolveActiveOrg } from "@/lib/auth/server";
import { podeAdministrarEmpresa } from "@/lib/auth/pode-administrar-empresa";
import { desligarNuvemshop, inventariarNuvemshop } from "@/lib/nuvemshop/webhooks-da-loja";
import { createAdminClient } from "@/lib/supabase/admin";

export type DisconnectResult =
  | { ok: true }
  | { ok: false; error: "auth_required" | "no_active_org" | "forbidden" | "mfa_required" | "not_connected" | "reconnected" | "db_error" };

export async function disconnectNuvemshop(): Promise<DisconnectResult> {
  const user = await loadAuthUser();
  if (!user) return { ok: false, error: "auth_required" };

  if (supportWriteError(user.support)) return { ok: false, error: "forbidden" };
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) return { ok: false, error: "no_active_org" };

  if (!podeAdministrarEmpresa(user, activeOrg)) {
    return { ok: false, error: "forbidden" };
  }
  if (await mfaEmDivida()) return { ok: false, error: "mfa_required" };

  const admin = createAdminClient();
  const { data: existing, error: lookupErr } = await admin
    .from("tenant_integrations")
    .select("id, last_sync_at")
    .eq("organization_id", activeOrg.orgId)
    .eq("provider", "nuvemshop")
    .maybeSingle();

  if (lookupErr) return { ok: false, error: "db_error" };
  if (!existing) return { ok: false, error: "not_connected" };

  // Best-effort: derrubar os webhooks registrados na loja enquanto o token
  // ainda abre. Falha aqui NÃO recusa a desconexão — o dono clicou para
  // desconectar, e a reconexão registra os webhooks de novo.
  const loja = await inventariarNuvemshop(admin, activeOrg.orgId);
  if (loja) await desligarNuvemshop(activeOrg.orgId, loja);

  // A remoção leva segundos, e nesse meio-tempo alguém pode reconectar. Só o
  // callback do OAuth grava `last_sync_at` nesta linha: se ele mudou, o token
  // guardado já é o da conexão nova, e não é este que se apaga.
  const gravacao = admin
    .from("tenant_integrations")
    .update({
      status: "disconnected",
      status_reason: "user_disconnected",
      // A coluna é NOT NULL: bytea vazio, como o `store/redact` grava.
      oauth_access_token_encrypted: "\\x",
      oauth_refresh_token_encrypted: null,
    })
    .eq("organization_id", activeOrg.orgId)
    .eq("id", existing.id);
  const { data: gravadas, error: updErr } = await (existing.last_sync_at === null
    ? gravacao.is("last_sync_at", null)
    : gravacao.eq("last_sync_at", existing.last_sync_at)
  ).select("id");

  if (updErr) return { ok: false, error: "db_error" };
  if (!gravadas?.length) {
    revalidatePath("/app/integrations/nuvemshop");
    return { ok: false, error: "reconnected" };
  }

  await audit({
    action: "nuvemshop.disconnected",
    organizationId: activeOrg.orgId,
    actorUserId: user.id,
    resourceType: "tenant_integration",
    resourceId: existing.id,
  });

  revalidatePath("/app/integrations/nuvemshop");
  return { ok: true };
}
