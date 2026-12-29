import { randomUUID } from "node:crypto";
import type { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { mfaEmDivida } from "@/lib/auth/server";
import { requireRole } from "@/lib/auth/require-role";
import {
  conectarGerenciado,
  conectarManual,
  desconectar,
  estadoDasConexoes,
  reconectar,
} from "@/lib/channels/whatsapp-qr";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";
import { basePublicaDaInstalacao } from "@/lib/webhooks/url-publica";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const urlHttp = z
  .string()
  .trim()
  .max(500)
  .url()
  .refine((valor) => {
    try {
      const protocolo = new URL(valor).protocol;
      return protocolo === "http:" || protocolo === "https:";
    } catch {
      return false;
    }
  });

const corpoSchema = z.discriminatedUnion("acao", [
  z.object({
    acao: z.literal("conectar_gerenciado"),
    display_name: z.string().trim().max(80).optional(),
  }),
  z.object({
    acao: z.literal("conectar_manual"),
    base_url: urlHttp,
    token: z.string().trim().min(8).max(500),
    display_name: z.string().trim().max(80).optional(),
  }),
  z.object({ acao: z.literal("reconectar"), session_id: z.string().uuid() }),
  z.object({ acao: z.literal("desconectar"), session_id: z.string().uuid() }),
]);

export async function GET(_req: NextRequest): Promise<NextResponse> {
  const requestId = randomUUID();
  const authz = await requireRole("admin", { requestId, resource: "channels_whatsapp_qr" });
  if (!authz.ok) return authz.response;
  // Paridade com o GET de `channel-sessions`: a listagem só devolve metadados de
  // conexão (sem token/segredo/base URL) e não é mutação; o portão de MFA fica nas
  // rotas que agem no provedor (POST daqui e GET de status).
  const estado = await estadoDasConexoes(createAdminClient(), authz.org.orgId);
  return ok(estado, { requestId });
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();
  const authz = await requireRole("admin", { requestId, resource: "channels_whatsapp_qr" });
  if (!authz.ok) return authz.response;
  if (await mfaEmDivida()) {
    return fail("mfa_required", "Confirme a verificação em duas etapas.", 403, { requestId });
  }

  const parsed = corpoSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return fail("invalid_request", "Confira os dados da conexão e tente de novo.", 422, { requestId });
  }
  const admin = createAdminClient();
  const orgId = authz.org.orgId;
  const acao = parsed.data;

  if (acao.acao === "conectar_gerenciado" || acao.acao === "conectar_manual") {
    const r =
      acao.acao === "conectar_gerenciado"
        ? await conectarGerenciado(admin, {
            organizationId: orgId,
            webhookUrlBase: basePublicaDaInstalacao(req),
            displayName: acao.display_name,
            userId: authz.user.id,
            requestId,
          })
        : await conectarManual(admin, {
            organizationId: orgId,
            baseUrl: acao.base_url,
            token: acao.token,
            webhookUrlBase: basePublicaDaInstalacao(req),
            displayName: acao.display_name,
            userId: authz.user.id,
            requestId,
          });
    if (!r.ok) return fail(r.code, r.message, r.status, { requestId });
    void audit({
      action: "channel.connected",
      actorUserId: authz.user.id,
      organizationId: orgId,
      resourceType: "channel_session",
      resourceId: r.channelSessionId,
      requestId,
      metadata: {
        canal: "whatsapp_qr",
        modo: acao.acao === "conectar_gerenciado" ? "gerenciado" : "manual",
        ...(r.instanceId ? { instance_id: r.instanceId } : {}),
        ...(acao.acao === "conectar_manual" ? { base_url_host: new URL(acao.base_url).host } : {}),
      },
    });
    return ok(
      {
        connected: true,
        channel_session_id: r.channelSessionId,
        display_name: r.displayName,
        webhook_url: r.webhookUrl,
        status: "STARTING",
      },
      { requestId },
    );
  }

  if (acao.acao === "reconectar") {
    const r = await reconectar(admin, { organizationId: orgId, channelSessionId: acao.session_id });
    if (!r.ok) return fail(r.code, r.message, r.status, { requestId });
    void audit({
      action: "channel.reconnected",
      actorUserId: authz.user.id,
      organizationId: orgId,
      resourceType: "channel_session",
      resourceId: acao.session_id,
      requestId,
      metadata: { canal: "whatsapp_qr" },
    });
    return ok({ reconnected: true, session_id: acao.session_id, status: r.status }, { requestId });
  }

  const r = await desconectar(admin, {
    organizationId: orgId,
    channelSessionId: acao.session_id,
    userId: authz.user.id,
    requestId,
  });
  if (!r.ok) return fail(r.code, r.message, r.status, { requestId });
  void audit({
    action: "channel.archived",
    actorUserId: authz.user.id,
    organizationId: orgId,
    resourceType: "channel_session",
    resourceId: acao.session_id,
    requestId,
    metadata: { canal: "whatsapp_qr", webhook: r.webhook },
  });
  return ok({ disconnected: true, webhook: r.webhook }, { requestId });
}
