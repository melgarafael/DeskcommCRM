import { randomUUID } from "node:crypto";
import type { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import {
  acharSessaoDoEmail,
  conectarEmail,
  desconectarEmail,
  ROTULO_DO_CANAL,
} from "@/lib/channels/email/connect";
import { estadoDaContaResend } from "@/lib/email/resend-da-organizacao";
import type { Idioma } from "@/lib/i18n/idiomas";
import { traduzir } from "@/lib/i18n/dicionario";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";
import { basePublicaDaInstalacao } from "@/lib/webhooks/url-publica";

/**
 * GET    /api/v1/channels/email — estado da conexão da caixa.
 * POST   /api/v1/channels/email — grava a conexão (endereço + segredo do webhook).
 * DELETE /api/v1/channels/email — desconecta (arquiva) a caixa ativa.
 *
 * O caminho, o corpo e a resposta NÃO citam o provider nem as colunas dele: a
 * identidade e as consultas moram em `lib/channels/email/connect.ts`, e é o
 * `lint:channels` (invariante 1 da doutrina `restricao-de-canal.md`) que cobra
 * isso. A tela fala em "endereço da caixa" e "segredo do webhook".
 *
 * Nenhuma resposta devolve o segredo do webhook — nem em claro, nem cifrado. A
 * tela sabe que ele existe (`has_webhook_secret`), não qual é.
 */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const conectarSchema = z.object({
  email_address: z.string().trim().email().max(320),
  webhook_secret: z.string().trim().min(8).max(400),
});

function urlDoWebhook(req: NextRequest, token: string): string {
  return `${basePublicaDaInstalacao(req)}/api/v1/webhooks/channel/${token}`;
}

function mensagemDoErro(codigo: string, idioma: Idioma): string {
  switch (codigo) {
    case "email_address_invalid":
      return traduzir("Informe um endereço de caixa válido (ex.: atendimento@suaempresa.com).", idioma);
    case "email_webhook_secret_missing":
      return traduzir("Cole o segredo do webhook que começa com whsec_.", idioma);
    case "email_account_missing":
      return traduzir(
        "A conta Resend da organização não está configurada. Peça a quem administra a empresa para conectar a conta antes.",
        idioma,
      );
    case "email_account_unavailable":
      return traduzir("Não foi possível ler a conta de e-mail agora. Tente de novo.", idioma);
    case "email_address_in_use":
      return traduzir(
        "Esta caixa já está conectada em outra sessão ou empresa. Desconecte-a lá antes de conectar de novo.",
        idioma,
      );
    case "email_encryption_unavailable":
      return traduzir("Não foi possível cifrar o segredo do webhook; nada foi gravado.", idioma);
    case "email_lookup_failed":
      return traduzir("Não foi possível conferir a caixa agora. Tente de novo.", idioma);
    case "email_not_connected":
      return traduzir("Nenhuma caixa de e-mail está conectada.", idioma);
    case "email_save_failed":
      return traduzir("Não foi possível gravar a conexão da caixa. Tente de novo.", idioma);
    default:
      return traduzir("Não foi possível conectar a caixa de e-mail.", idioma);
  }
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  const requestId = randomUUID();
  const authz = await requireRole("admin", { requestId, resource: "channels_email" });
  if (!authz.ok) return authz.response;

  const admin = createAdminClient();
  let sessao: Awaited<ReturnType<typeof acharSessaoDoEmail>>;
  let conta: Awaited<ReturnType<typeof estadoDaContaResend>>;
  try {
    [sessao, conta] = await Promise.all([
      acharSessaoDoEmail(admin, authz.org.orgId),
      estadoDaContaResend(admin, authz.org.orgId),
    ]);
  } catch (err) {
    return fail("internal_error", err instanceof Error ? err.message : "lookup_failed", 500, { requestId });
  }
  const ativa = sessao && !sessao.archivedAt ? sessao : null;

  return ok(
    {
      label: ROTULO_DO_CANAL,
      connected: Boolean(ativa),
      channel_session_id: ativa?.id ?? null,
      email_address: ativa?.emailAddress ?? null,
      status: ativa?.status ?? null,
      webhook_url: ativa?.webhookPathToken ? urlDoWebhook(req, ativa.webhookPathToken) : null,
      account_ready: Boolean(conta),
      has_webhook_secret: Boolean(ativa?.hasWebhookSecret),
    },
    { requestId },
  );
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("admin", { requestId, resource: "channels_email" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);

  const parsed = conectarSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return fail("invalid_request", t("Informe o endereço da caixa e o segredo do webhook."), 422, {
      requestId,
    });
  }

  const admin = createAdminClient();
  const resultado = await conectarEmail(admin, {
    organizationId: authz.org.orgId,
    endereco: parsed.data.email_address,
    segredoDoWebhook: parsed.data.webhook_secret,
    userId: authz.user.id,
    requestId,
  });
  if (!resultado.ok) {
    return fail("invalid_request", mensagemDoErro(resultado.reason, authz.user.idioma), resultado.status, {
      requestId,
    });
  }

  // A volta de um canal arquivado já é auditada por `reactivateChannelSession`.
  if (!resultado.reactivated) {
    void audit({
      action: "channel.connected",
      actorUserId: authz.user.id,
      organizationId: authz.org.orgId,
      resourceType: "channel_session",
      resourceId: resultado.channelSessionId,
      requestId,
      // NUNCA o segredo do webhook: o endereço da caixa é público para quem
      // opera a empresa e basta para quem for investigar.
      metadata: { canal: "email", email_address: resultado.emailAddress },
    });
  }

  return ok(
    {
      label: ROTULO_DO_CANAL,
      connected: true,
      channel_session_id: resultado.channelSessionId,
      email_address: resultado.emailAddress,
      status: resultado.status,
      webhook_url: urlDoWebhook(req, resultado.webhookPathToken),
      account_ready: true,
      has_webhook_secret: true,
    },
    { requestId },
  );
}

export async function DELETE(_req: NextRequest): Promise<NextResponse> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("admin", { requestId, resource: "channels_email" });
  if (!authz.ok) return authz.response;

  const admin = createAdminClient();
  const resultado = await desconectarEmail(admin, authz.org.orgId);
  if (!resultado.ok) {
    return fail("invalid_request", mensagemDoErro(resultado.reason, authz.user.idioma), resultado.status, {
      requestId,
    });
  }

  void audit({
    action: "channel.archived",
    actorUserId: authz.user.id,
    organizationId: authz.org.orgId,
    resourceType: "channel_session",
    resourceId: resultado.channelSessionId,
    requestId,
    metadata: { canal: "email", email_address: resultado.emailAddress },
  });

  return ok({ connected: false }, { requestId });
}
