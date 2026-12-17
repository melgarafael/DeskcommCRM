/**
 * Conexão do canal de SMS (#4415).
 *
 * GET  → o estado da conexão da organização (sem segredo nenhum na resposta).
 * POST → conecta: confere na conta do fornecedor que a chave vale e que o
 *        número é dela, grava a conexão e aponta o recebimento do número para a
 *        URL deste CRM. O registro de remetente dos EUA (A2P 10DLC) é feito no
 *        fornecedor ANTES — o número chega pronto.
 *
 * Só `admin` conecta canal, como nos demais. A organização sai da sessão
 * (`requireRole`), nunca do corpo.
 *
 * O canal é MÓDULO OPCIONAL da instalação, no molde do robô de mensagens
 * (`app/api/v1/channels/bot/route.ts`): com `canal_sms` desligado em
 * `/admin/sistema`, as duas respondem 404 antes de ler o corpo ou o banco.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import {
  acharNumeroNaConta,
  acharSessaoDeSms,
  apontarRecebimentoDoNumero,
  ROTULO_DO_CANAL_SMS,
  salvarSessaoDeSms,
  prepararSolturaDoNumeroAnterior,
  type SolturaDoNumeroAnterior,
} from "@/lib/channels/sms";
import { traduzirLimiteDoPlano } from "@/lib/cobranca/limites";
import { traduzir } from "@/lib/i18n/dicionario";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { encryptWebhookSecret } from "@/lib/webhooks/secrets";
import { basePublicaDaInstalacao } from "@/lib/webhooks/url-publica";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const conectarSchema = z.object({
  account_sid: z.string().trim().regex(/^AC[0-9a-f]{32}$/i),
  auth_token: z.string().trim().min(16).max(200),
  phone_number: z.string().trim().regex(/^\+[1-9]\d{7,14}$/),
});

function urlDeRecebimento(req: NextRequest, token: string): string {
  return `${basePublicaDaInstalacao(req)}/api/v1/webhooks/channel/${token}`;
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  const requestId = randomUUID();
  const authz = await requireRole("admin", { area: "canais", requestId, resource: "channels_sms" });
  if (!authz.ok) return authz.response;

  const admin = createAdminClient();
  if (!(await moduloLigado(admin, "canal_sms", authz.org.orgId))) return fail("not_found", "Not found", 404, { requestId });
  const sessao = await acharSessaoDeSms(admin, authz.org.orgId);
  const ativa = sessao && !sessao.archivedAt ? sessao : null;
  return ok(
    {
      label: ROTULO_DO_CANAL_SMS,
      connected: Boolean(ativa),
      channel_session_id: ativa?.id ?? null,
      phone_number: ativa?.numero ?? null,
      display_name: ativa?.displayName ?? null,
      status: ativa?.status ?? null,
      webhook_url: ativa?.webhookPathToken ? urlDeRecebimento(req, ativa.webhookPathToken) : null,
    },
    { requestId },
  );
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();
  const authz = await requireRole("admin", { area: "canais", requestId, resource: "channels_sms" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const orgId = authz.org.orgId;

  const admin = createAdminClient();
  if (!(await moduloLigado(admin, "canal_sms", orgId))) return fail("not_found", "Not found", 404, { requestId });

  const parsed = conectarSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return fail(
      "invalid_request",
      t("Confira os três campos: o Account SID (começa com AC), o Auth Token e o número no formato +1…"),
      422,
      { requestId },
    );
  }
  const creds = { accountSid: parsed.data.account_sid, authToken: parsed.data.auth_token };

  const achado = await acharNumeroNaConta(creds, parsed.data.phone_number);
  if (!achado.ok) {
    const mensagem =
      achado.motivo === "credencial"
        ? t("A conta de SMS recusou o Account SID ou o Auth Token. Copie os dois de novo do painel.")
        : achado.motivo === "numero_fora_da_conta"
          ? t("Este número não está nesta conta de SMS. Confira o número ou a conta.")
          : t("Não foi possível falar com a conta de SMS agora. Tente de novo em instantes.");
    return fail("invalid_request", mensagem, 422, { requestId });
  }

  const chaveCifrada = await encryptWebhookSecret(admin, creds.authToken);
  if (!chaveCifrada) {
    return fail("invalid_request", t("cifra indisponível nesta instalação — a chave não foi gravada"), 422, {
      requestId,
    });
  }

  const existente = await acharSessaoDeSms(admin, orgId);
  const trocouDeNumero = Boolean(existente?.numeroId && existente.numeroId !== achado.numeroId);

  // Outro número na mesma conexão: o anterior para de apontar para cá, para o
  // SMS que ainda chega nele não ser aceito com 200 e sumir. A chave da conta
  // antiga mora na linha, então ela é lida ANTES de gravar; a soltura no
  // fornecedor, que não se desfaz, só roda DEPOIS de a gravação dar certo. Se
  // a gravação falhar, o número antigo segue conectado e recebendo. Conexão
  // arquivada já devolveu o recebimento ao desconectar (e a chave dela virou
  // lixo aleatório), então não há o que soltar.
  const soltarAnterior =
    existente && trocouDeNumero && !existente.archivedAt
      ? await prepararSolturaDoNumeroAnterior(admin, {
          organizationId: orgId,
          channelSessionId: existente.id,
          numeroIdAnterior: existente.numeroId as string,
          contaAnterior: existente.contaId,
          credenciaisNovas: creds,
        })
      : null;

  // O nome gravado é o do número de antes ("SMS +1…" ou o apelido dele no
  // fornecedor): com outro número, o rótulo nasce de novo.
  const displayName =
    (!trocouDeNumero && existente?.displayName) || achado.nome || `${ROTULO_DO_CANAL_SMS} ${achado.numero}`;
  const salvo = await salvarSessaoDeSms(admin, {
    organizationId: orgId,
    existente,
    numeroId: achado.numeroId,
    contaId: creds.accountSid,
    numero: achado.numero,
    chaveCifrada,
    displayName,
    userId: authz.user.id,
    requestId,
  });
  if (salvo.error) {
    const limite = traduzirLimiteDoPlano(salvo.error, authz.user.idioma);
    if (limite) return fail(limite.code, limite.message, 409, { requestId, details: limite.details });
    // Um índice único recusou. O texto do Postgres não vai para a tela; o nome
    // da restrição diz qual vínculo já existe:
    // - o telefone já está noutro canal ATIVO desta organização (o WhatsApp,
    //   por exemplo): pela decisão de 17/11, um número vale para um canal só;
    // - senão, o número já tem conexão de SMS ativa noutra organização, ou um
    //   segundo clique gravou primeiro (índice do número ou o de uma conexão
    //   de SMS ativa por organização).
    if (salvo.codigo === "23505") {
      const mensagem =
        salvo.restricao === "channel_sessions_phone_per_org_unique"
          ? t("Este número já está conectado em outro canal desta empresa, como o WhatsApp. Desconecte o número lá antes de conectá-lo por SMS.")
          : t("Este número já está conectado ao SMS. Atualize a página; se ele estiver em outra conta do CRM, desconecte lá primeiro.");
      return fail("conflict", mensagem, 409, { requestId });
    }
    logger.error("[sms] a conexão não foi gravada", {
      organization_id: orgId,
      code: salvo.codigo,
      request_id: requestId,
    });
    return fail("internal_error", t("Não foi possível gravar a conexão de SMS agora. Tente de novo em instantes."), 500, {
      requestId,
    });
  }

  const numeroAnterior: SolturaDoNumeroAnterior | null = soltarAnterior ? await soltarAnterior() : null;
  if (numeroAnterior !== null && numeroAnterior !== "desfeito") {
    logger.warn("[sms] troca de número: o recebimento do número anterior não foi devolvido", {
      organization_id: orgId,
      channel_session_id: existente?.id ?? null,
      resultado: numeroAnterior,
      request_id: requestId,
    });
  }

  // O recebimento: apontar o número para cá. Falhar aqui não desfaz a
  // conexão — o envio já funciona —, mas a tela precisa dizer, com a URL para
  // colar à mão (número dentro de um Messaging Service recebe pelo serviço).
  const webhookUrl = salvo.webhookPathToken ? urlDeRecebimento(req, salvo.webhookPathToken) : null;
  const apontado = webhookUrl
    ? await apontarRecebimentoDoNumero(creds, achado.numeroId, webhookUrl)
    : { ok: false as const, detalhe: "sem token de recebimento" };
  if (!apontado.ok) {
    logger.warn("[sms] conexão gravada, mas o recebimento do número não foi apontado", {
      organization_id: orgId,
      channel_session_id: salvo.channelSessionId,
      detail: apontado.detalhe.slice(0, 160),
      request_id: requestId,
    });
  }

  void audit({
    action: "channel.connected",
    actorUserId: authz.user.id,
    organizationId: orgId,
    resourceType: "channel_session",
    resourceId: salvo.channelSessionId,
    requestId,
    metadata: {
      canal: "sms",
      phone_number: achado.numero,
      recebimento_apontado: apontado.ok,
      ...(numeroAnterior ? { numero_anterior: existente?.numero ?? null, recebimento_anterior: numeroAnterior } : {}),
    },
  });

  return ok(
    {
      connected: true,
      phone_number: achado.numero,
      display_name: displayName,
      webhook_url: webhookUrl,
      receiving_configured: apontado.ok,
    },
    { requestId },
  );
}
