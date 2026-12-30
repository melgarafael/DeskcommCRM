/**
 * POST /api/v1/admin/tenants/[id]/assinatura/link-por-email — o dono manda o link de pagamento em
 * aberto ao e-mail de quem administra a empresa, em vez de copiar e colar.
 *
 * O link sai do BANCO, nunca do corpo: um endereço vindo de quem chama faria desta rota um disparador
 * de link qualquer com a marca da instalação. O destinatário também não é escolhido: é o mesmo
 * administrador do "Gerar link" (`emailDoAdminDaEmpresa`), nunca o dono da instalação.
 */
import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import {
  falhaDaEscritaDePlatformAdmin,
  requirePlatformAdminEscrita,
  type PlatformAdminContext,
} from "@/lib/auth/requirePlatformAdmin";
import { emailDoAdminDaEmpresa, enviarLinkDePagamento } from "@/lib/cobranca/emails";
import { linkDePagamentoSeguro } from "@/lib/cobranca/link";
import { enderecoDeEmail } from "@/lib/email/envio-da-organizacao";
import { emailConfigurado } from "@/lib/email/roteador";
import { idiomaDoAviso } from "@/lib/i18n/idioma-do-aviso";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

const LIMITE_POR_HORA = 5;

export async function POST(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id: tenantId } = await params;
  const supportDenied = await requireSupportWrite(tenantId);
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();

  let adminCtx: PlatformAdminContext;
  try {
    adminCtx = await requirePlatformAdminEscrita();
  } catch (err) {
    return falhaDaEscritaDePlatformAdmin(err, requestId);
  }

  const admin = createAdminClient();
  if (!(await moduloLigado(admin, "cobranca")) || !z.string().uuid().safeParse(tenantId).success) {
    return fail("not_found", "Not found", 404, { requestId });
  }
  if (!(await emailConfigurado())) {
    return fail("unavailable", "Configure o envio de e-mail da instalação antes de mandar o link.", 503, { requestId });
  }

  const { data: linha, error } = await admin
    .from("cobranca_assinaturas")
    .select("link_de_pagamento, checkout_url, checkout_expira_em")
    .eq("organization_id", tenantId)
    .maybeSingle();
  if (error) return fail("internal_error", "Não foi possível ler a assinatura.", 500, { requestId });
  const a = linha as {
    link_de_pagamento: string | null;
    checkout_url: string | null;
    checkout_expira_em: string | null;
  } | null;
  // O link recém-gerado vence o da última releitura; vencido, ele não conta.
  const checkoutVivo =
    a?.checkout_url && a.checkout_expira_em && new Date(a.checkout_expira_em).getTime() > Date.now()
      ? a.checkout_url
      : null;
  const link = linkDePagamentoSeguro(checkoutVivo) ?? linkDePagamentoSeguro(a?.link_de_pagamento);
  if (!link) {
    return fail("sem_link_de_pagamento", "Não há link de pagamento em aberto. Gere o link no painel da empresa e tente de novo.", 409, { requestId });
  }

  let para: string | null;
  try {
    para = enderecoDeEmail(await emailDoAdminDaEmpresa(admin, tenantId));
  } catch (e) {
    logger.error("cobranca: admins da empresa ilegíveis no envio do link", {
      requestId,
      organizationId: tenantId,
      motivo: e instanceof Error ? e.message : "desconhecido",
    });
    return fail("internal_error", "Não foi possível ler os administradores da empresa.", 500, { requestId });
  }
  if (!para) {
    return fail("empresa_sem_email", "A empresa ainda não tem administrador com e-mail válido. Copie o link e mande por outro meio.", 409, { requestId });
  }

  const teto = await checkRateLimit(`cobranca-link-email:${tenantId}`, LIMITE_POR_HORA, 3600);
  if (!teto.allowed) {
    return fail("rate_limited", "Este link já foi enviado várias vezes na última hora. Aguarde para mandar de novo.", 429, {
      requestId,
      headers: { "Retry-After": "3600" },
    });
  }

  const envio = await enviarLinkDePagamento({ id: tenantId, idioma: await idiomaDoAviso(admin, tenantId) }, para, link);
  if (!envio.ok) {
    logger.warn("cobranca.email_nao_saiu", {
      requestId,
      organization_id: tenantId,
      erro: envio.error ?? "desconhecido",
      via: envio.via ?? null,
    });
    // 502, não 503: o envio foi TENTADO, e o `apiClient` repete escrita com 503 — cada repetição
    // gastaria uma vaga do teto e poderia entregar o link em dobro (`lib/api/retentativa.ts`).
    return fail("email_send_failed", "O serviço de e-mail recusou o envio. Confira a configuração de e-mail, ou copie o link.", 502, { requestId });
  }

  void audit({
    action: "cobranca.link_enviado_por_email",
    actorUserId: adminCtx.user.id,
    actingAsPlatformAdmin: true,
    bypassedRls: true,
    organizationId: tenantId,
    resourceType: "cobranca_assinatura",
    resourceId: tenantId,
    requestId,
    metadata: { via: envio.via ?? null },
  });
  return ok({ enviado_para: para }, { requestId });
}
