import { supportCallbackWriteAllowed } from "@/lib/impersonate/support";
/**
 * GET /api/v1/integrations/nuvemshop/callback
 *
 * OAuth callback. Validates state, exchanges code for token, encrypts it,
 * upserts tenant_integrations, and registers the 8 mandatory webhooks.
 *
 * Failure modes redirect back to the UI with `?error=<code>`. The action is
 * audited either way.
 */

import { randomBytes, randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { env } from "@/lib/env";
import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import { getConfig, SUBSCRIBED_EVENTS, eventToSlug } from "@/lib/nuvemshop/config";
import { exchangeCodeForToken } from "@/lib/nuvemshop/oauth";
import { NuvemshopApiClient } from "@/lib/nuvemshop/api-client";
import { verifyState } from "@/lib/nuvemshop/state";
import { liberarLojaDeOutrasEmpresas } from "@/lib/nuvemshop/loja-em-varias-empresas";
import { logger } from "@/lib/logger";
import { comIdDaRequisicao } from "@/lib/api/wrappers";
import { respostaDePonte } from "@/lib/auth/ponte-de-volta";
import { marcaDaSaida } from "@/lib/branding/saida";

export const dynamic = "force-dynamic";

/**
 * A volta para `/app/integrations/nuvemshop` — por PONTE, não por 302 (#4335).
 *
 * O navegador chega aqui vindo da Nuvemshop: a cadeia de navegação começou em
 * outro site, e o cookie de sessão é `sameSite: "strict"` — ele não viaja num
 * initiator cross-site. Um 302 daqui para uma tela do `/app` continua a mesma
 * cadeia, o `proxy.ts` não enxerga usuário e a pessoa cai em `/login` com a
 * integração JÁ conectada. Mesma classe da #1646; mesmo conserto: documento
 * same-origin com 200, cujo `location.replace` é disparado por nós.
 */
async function voltarParaATela(path: string, req: NextRequest): Promise<NextResponse> {
  const base = env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";
  const destino = new URL(path, base);
  const marca = await marcaDaSaida(null);
  const ponte = respostaDePonte(
    `${destino.pathname}${destino.search}`,
    marca.nome,
    "Voltando para a sua integração…",
  );
  return comIdDaRequisicao(
    new NextResponse(ponte.body, { status: ponte.status, headers: ponte.headers }),
    req,
  );
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const stateParam = url.searchParams.get("state");

  const cfg = getConfig();
  if (!cfg) {
    return await voltarParaATela(`/app/integrations/nuvemshop?error=not_configured`, req);
  }

  const state = verifyState(stateParam);
  if (!state) {
    await audit({
      action: "nuvemshop.oauth_failed",
      metadata: { reason: "invalid_state" },
    });
    return await voltarParaATela(`/app/integrations/nuvemshop?error=invalid_state`, req);
  }

  if (!code) {
    await audit({
      action: "nuvemshop.oauth_failed",
      organizationId: state.orgId,
      metadata: { reason: "missing_code" },
    });
    return await voltarParaATela(`/app/integrations/nuvemshop?error=missing_code`, req);
  }

  if (!(await supportCallbackWriteAllowed(state.orgId, state.userId, state.authSessionId))) return await voltarParaATela("/app/integrations/nuvemshop?error=invalid_state", req);

  const admin = createAdminClient();

  // O retorno vale UMA vez: o nonce do `state` é queimado ANTES da troca, na
  // mesma tabela e pela mesma razão do callback do Google Agenda
  // (`app/api/v1/agenda/google/callback/route.ts`). Todo `state` emitido hoje
  // carrega a pessoa (`connectNuvemshop`); sem ela não há linha a gravar, e
  // sem gravar não há uso único a garantir — recusa, como qualquer outro erro.
  const { error: erroDoNonce } = state.userId
    ? await admin.from("calendar_oauth_nonces").insert({
        nonce: state.nonce,
        organization_id: state.orgId,
        user_id: state.userId,
        expira_em: new Date(state.expMs).toISOString(),
      })
    : { error: { code: "sem_pessoa" } };
  if (erroDoNonce) {
    await audit({
      action: "nuvemshop.oauth_failed",
      organizationId: state.orgId,
      metadata: { reason: erroDoNonce.code === "23505" ? "state_reused" : "nonce_unavailable" },
    });
    return await voltarParaATela(`/app/integrations/nuvemshop?error=invalid_state`, req);
  }

  // Exchange code for access token.
  const tokenRes = await exchangeCodeForToken(code, cfg);
  if (!tokenRes.ok) {
    await audit({
      action: "nuvemshop.oauth_failed",
      organizationId: state.orgId,
      metadata: { reason: tokenRes.error, status: tokenRes.status ?? null },
    });
    return await voltarParaATela(`/app/integrations/nuvemshop?error=${tokenRes.error}`, req);
  }

  const { accessToken, scope, storeId } = tokenRes;

  // Encrypt access token + webhook secret (we keep the client_secret in env, but
  // tenant_integrations.webhook_secret_encrypted is NOT NULL — we store the
  // app's client_secret encrypted so the webhook handler can read it via the
  // same per-row decrypt path used by other providers). This also keeps the
  // door open for per-tenant rotation later.
  const encrypted = await admin.rpc("fn_encrypt_oauth", { plaintext: accessToken });
  if (encrypted.error || !encrypted.data) {
    await audit({
      action: "nuvemshop.oauth_failed",
      organizationId: state.orgId,
      metadata: { reason: "encrypt_failed", error: encrypted.error?.message ?? "no_data" },
    });
    return await voltarParaATela(`/app/integrations/nuvemshop?error=encrypt_failed`, req);
  }
  const webhookSecretEnc = await admin.rpc("fn_encrypt_oauth", {
    plaintext: cfg.clientSecret,
  });
  if (webhookSecretEnc.error || !webhookSecretEnc.data) {
    await audit({
      action: "nuvemshop.oauth_failed",
      organizationId: state.orgId,
      metadata: {
        reason: "encrypt_failed",
        error: webhookSecretEnc.error?.message ?? "no_data",
      },
    });
    return await voltarParaATela(`/app/integrations/nuvemshop?error=encrypt_failed`, req);
  }

  const webhookPathToken = randomBytes(24).toString("hex");
  const scopes = scope ? scope.split(/[\s,]+/).filter(Boolean) : [];

  // Upsert tenant_integrations row.
  const { data: integration, error: upsertErr } = await admin
    .from("tenant_integrations")
    .upsert(
      {
        organization_id: state.orgId,
        provider: "nuvemshop",
        oauth_access_token_encrypted: encrypted.data,
        scopes,
        status: "healthy",
        store_metadata: { store_id: storeId },
        webhook_path_token: webhookPathToken,
        webhook_secret_encrypted: webhookSecretEnc.data,
        webhook_subscriptions: {},
        last_sync_at: new Date().toISOString(),
      },
      { onConflict: "organization_id,provider" },
    ).select("id").single();

  if (upsertErr) {
    await audit({
      action: "nuvemshop.oauth_failed",
      organizationId: state.orgId,
      metadata: { reason: "db_upsert_failed", error: upsertErr.message },
    });
    return await voltarParaATela(`/app/integrations/nuvemshop?error=db_upsert_failed`, req);
  }

  // Reinstalação da MESMA loja em outra organização: a linha que ficou lá com
  // o mesmo número (em qualquer status, porque nada consome o `app/uninstalled`)
  // faria todo webhook da loja casar com duas linhas e ser recusado. Ela é
  // desconectada, perde o número e as credenciais, e a organização antiga
  // recebe o registro na auditoria. Depois do upsert, e não antes: se a conexão falhar,
  // a linha antiga continua sendo a da loja. Falhar aqui não desfaz a conexão,
  // mas não passa calado: vai ao log e à auditoria abaixo.
  let lojasLiberadas: number | null = null;
  try {
    lojasLiberadas = await liberarLojaDeOutrasEmpresas(admin, state.orgId, storeId);
  } catch (err) {
    logger.error("[nuvemshop.callback] loja não liberada de outra organização", {
      organization_id: state.orgId,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  // Register the 8 webhooks. Best-effort: log failures but don't roll back.
  const subscriptions: Record<string, { id: number | null; error?: string }> = {};
  const baseUrl = env.NEXT_PUBLIC_APP_URL.replace(/\/$/, "");
  const client = new NuvemshopApiClient({ storeId, accessToken });
  for (const event of SUBSCRIBED_EVENTS) {
    const target = `${baseUrl}/api/v1/webhooks/nuvemshop/${eventToSlug(event)}`;
    try {
      const wh = await client.createWebhook(event, target);
      subscriptions[event] = { id: wh.id ?? null };
    } catch (err) {
      const msg = err instanceof Error ? err.message : "unknown_error";
      subscriptions[event] = { id: null, error: msg };
    }
  }

  await admin
    .from("tenant_integrations")
    .update({ webhook_subscriptions: subscriptions })
    .eq("organization_id", state.orgId)
    .eq("provider", "nuvemshop");

  // CARGA INICIAL DO CATÁLOGO. Sem ela, a loja recém-conectada só ganhava
  // material quando alguém editasse um produto — e o acervo do agente ficava
  // vazio enquanto a tela dizia "conectado". O worker trata este evento
  // listando a loja inteira, que é o único modo que `pedacosDeCatalogo` tem.
  const { error: backfillErr } = await admin.rpc("emit_event", {
    p_event_type: "nuvemshop.product_synced",
    p_entity_kind: "nuvemshop_integration",
    p_entity_id: null,
    p_payload: { catalogo_inteiro: true, store_id: storeId },
    p_metadata: { origem: "conexao" },
    p_organization_id: state.orgId,
  });
  if (backfillErr) {
    // Não derruba a conexão: ela está feita, e o catálogo pode ser
    // sincronizado depois. O que não pode é a falha passar em silêncio.
    console.error("[nuvemshop.callback] carga inicial não enfileirada", backfillErr.message);
  }

  await audit({
    actorUserId: state.userId,
    actorAuthSessionId: state.authSessionId,
    action: "nuvemshop.connected",
    organizationId: state.orgId,
    resourceType: "tenant_integration",
    resourceId: integration?.id,
    requestId: randomUUID(),
    metadata: {
      store_id: storeId,
      scopes,
      // Quantas linhas de OUTRAS organizações perderam o número da loja;
      // `null` quando a liberação falhou.
      lojas_liberadas: lojasLiberadas,
      webhooks_registered: Object.entries(subscriptions)
        .filter(([, v]) => v.id !== null)
        .map(([k]) => k),
      webhooks_failed: Object.entries(subscriptions)
        .filter(([, v]) => v.id === null)
        .map(([k]) => k),
    },
  });

  return await voltarParaATela(`/app/integrations/nuvemshop?ok=1`, req);
}
