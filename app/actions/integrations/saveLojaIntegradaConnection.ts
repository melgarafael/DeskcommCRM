"use server";

/**
 * Salvar a conexão da Loja Integrada (#5315) — a chave da loja e o segredo que
 * a plataforma manda no header `x-loja-integrada-token`.
 *
 * ─── Por que o segredo NUNCA é gravado em claro ─────────────────────────────
 *
 * `encryptWebhookSecret` chama `fn_encrypt_oauth` (pgp_sym AES-256, chave na GUC
 * da instalação). Se a RPC não puder cifrar, o save RECUSA. Cair para texto puro
 * trocaria "não dá para configurar" por "está configurado e desprotegido", e o
 * segundo não tem sintoma — é a mesma decisão de `updateAdPlatformConnection.ts`
 * e de `updateGoogleOAuth.ts`.
 *
 * ─── Por que a linha inteira é upsert ───────────────────────────────────────
 *
 * A integração vive em `tenant_integrations`, cuja chave única é
 * `(organization_id, provider)`. `update` casaria zero linhas em quem nunca
 * conectou e devolveria SUCESSO — a tela diria "salvo" sem gravar nada. O
 * `upsert` com `onConflict` explícito é o que fecha esse modo de falha.
 */
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { loadAuthUser, mfaEmDivida, resolveActiveOrg } from "@/lib/auth/server";
import { podeAdministrarEmpresa } from "@/lib/auth/pode-administrar-empresa";
import { ipDoCliente } from "@/lib/http/ip-do-cliente";
import { supportWriteError } from "@/lib/impersonate/support";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { PROVEDOR } from "@/lib/loja-integrada/config";
import { createAdminClient } from "@/lib/supabase/admin";
import { encryptWebhookSecret } from "@/lib/webhooks/secrets";

export type SaveLojaIntegradaConnectionResult =
  | { ok: true }
  | {
      ok: false;
      error:
        | "validation_failed"
        | "unauthenticated"
        | "forbidden_tenant"
        | "forbidden_role"
        | "mfa_required"
        | "modulo_desligado"
        | "cifra_indisponivel"
        | "loja_ja_conectada"
        | "erro_ao_gravar";
      details?: unknown;
    };

const entradaSchema = z.object({
  /** O número da loja no painel da Loja Integrada; a rota casa por ele. */
  store_id: z.string().trim().min(1).max(32).regex(/^\d+$/, "só dígitos"),
  /**
   * O segredo combinado no painel da Loja Integrada. Sempre exigido: a tela
   * nunca mostra o valor de volta, e quem troca a chave da loja precisa colar o
   * segredo de novo. Vazio nunca significa "mantenha".
   */
  secret: z.string().trim().min(16).max(1000),
});

export type LojaIntegradaConnectionInput = z.infer<typeof entradaSchema>;

export async function saveLojaIntegradaConnection(
  input: LojaIntegradaConnectionInput,
): Promise<SaveLojaIntegradaConnectionResult> {
  const parsed = entradaSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: "validation_failed", details: parsed.error.flatten() };
  }

  const authUser = await loadAuthUser();
  if (!authUser) return { ok: false, error: "unauthenticated" };
  if (supportWriteError(authUser.support)) return { ok: false, error: "forbidden_role" };
  const activeOrg = await resolveActiveOrg(authUser);
  if (!activeOrg) return { ok: false, error: "forbidden_tenant" };
  if (!podeAdministrarEmpresa(authUser, activeOrg)) {
    return { ok: false, error: "forbidden_role" };
  }
  // Depois do papel, pelo mesmo motivo de `updateAdPlatformConnection.ts`:
  // quem nem tem o papel recebe a verdade sobre ele, não uma cobrança de MFA.
  if (await mfaEmDivida()) return { ok: false, error: "mfa_required" };

  const admin = createAdminClient();

  // O módulo é o teto da instalação. Desligado, nem a tela abre; a action
  // também recusa, para o caso de a aba já estar aberta quando ele foi desligado.
  if (!(await moduloLigado(admin, "loja_integrada"))) {
    return { ok: false, error: "modulo_desligado" };
  }

  const cifrado = await encryptWebhookSecret(admin, parsed.data.secret);
  if (!cifrado) return { ok: false, error: "cifra_indisponivel" };

  const { data: gravado, error } = await admin
    .from("tenant_integrations")
    .upsert(
      {
        organization_id: activeOrg.orgId,
        provider: PROVEDOR,
        // A tabela nasceu para OAuth e exige a coluna; a Loja Integrada não tem
        // token de acesso. O mesmo ciphertext ocupa o lugar e nunca é lido pela
        // rota — o que autentica o aviso é `webhook_secret_encrypted`.
        oauth_access_token_encrypted: cifrado,
        webhook_secret_encrypted: cifrado,
        scopes: [],
        status: "healthy",
        store_metadata: { store_id: parsed.data.store_id },
        webhook_subscriptions: {},
        updated_at: new Date().toISOString(),
      },
      { onConflict: "organization_id,provider" },
    )
    .select("id")
    .maybeSingle();

  // A chave da loja é única na instalação (índice
  // `tenant_integrations_loja_integrada_store_key`, migration 9714): o webhook
  // acha a empresa pelo número da loja, então um número aponta para uma só.
  if (error?.code === "23505") return { ok: false, error: "loja_ja_conectada" };
  if (error) return { ok: false, error: "erro_ao_gravar", details: error.message };

  const hdrs = await headers();
  await audit({
    action: "loja_integrada.connected",
    actorUserId: authUser.id,
    organizationId: activeOrg.orgId,
    resourceType: "tenant_integration",
    resourceId: (gravado as { id?: string } | null)?.id ?? null,
    requestId: hdrs.get("x-request-id") ?? undefined,
    ip: ipDoCliente(hdrs) ?? undefined,
    userAgent: hdrs.get("user-agent") ?? undefined,
    metadata: {
      store_id: parsed.data.store_id,
      // O QUE mudou, jamais o valor do segredo.
      segredo_trocado: true,
    },
  });

  revalidatePath("/app/integrations/loja-integrada");
  return { ok: true };
}
