/**
 * PATCH /api/v1/pagamentos/configuracao — liga ou desliga o PAGAMENTO NA CONVERSA
 * nesta empresa (`settings.pagamento_na_conversa.ativa`), issue #4058 fatia 2.
 *
 * Molde de `/api/v1/hotelaria/configuracao`:
 *  - admin, por sessão;
 *  - LIGAR exige o módulo `link_de_pagamento` INSTALADO no servidor (ADR-0002);
 *    DESLIGAR segue livre para nenhuma empresa ficar presa;
 *  - `settings` é jsonb compartilhado: lê, mescla na chave e grava (nunca
 *    substitui o objeto inteiro);
 *  - desligar esconde tela/rotas e não apaga nada.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { traduzir } from "@/lib/i18n/dicionario";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { logger } from "@/lib/logger";
import { linkDePagamentoInstalado } from "@/lib/pagamentos/modulo";
import { PAGAMENTO_NA_CONVERSA_CHAVE } from "@/lib/schemas/settings";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const corpoSchema = z.strictObject({ ativa: z.boolean() });

export async function PATCH(req: NextRequest): Promise<Response> {
  const negado = await requireSupportWrite();
  if (negado) return negado;
  const requestId = randomUUID();
  const authz = await requireRole("admin", {
    requestId,
    resource: "pagamento_na_conversa_configuracao",
  });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const orgId = authz.org.orgId;

  const corpo = corpoSchema.safeParse(await req.json().catch(() => null));
  if (!corpo.success) return fail("validation_failed", t("Dados inválidos."), 422, { requestId });
  const { ativa } = corpo.data;

  const admin = createAdminClient();
  if (ativa && !(await linkDePagamentoInstalado(admin))) {
    return fail(
      "not_found",
      t("O módulo de pagamento na conversa não está instalado neste servidor."),
      404,
      { requestId },
    );
  }

  const { data: atual, error: erroDeLeitura } = await admin
    .from("organizations")
    .select("settings")
    .eq("id", orgId)
    .maybeSingle();
  if (erroDeLeitura || !atual) {
    logger.error("[pagamentos.configuracao] leitura das configurações falhou", {
      requestId,
      organization_id: orgId,
      erro: erroDeLeitura?.message ?? "organização não encontrada",
    });
    return fail("internal_error", t("Não foi possível salvar a configuração."), 500, { requestId });
  }
  const settings = ((atual as { settings?: unknown }).settings ?? {}) as Record<string, unknown>;
  const anterior = settings[PAGAMENTO_NA_CONVERSA_CHAVE];
  const doModulo =
    anterior && typeof anterior === "object" && !Array.isArray(anterior) ? anterior : {};

  const { error } = await admin
    .from("organizations")
    .update({ settings: { ...settings, [PAGAMENTO_NA_CONVERSA_CHAVE]: { ...doModulo, ativa } } })
    .eq("id", orgId);
  if (error) {
    logger.error("[pagamentos.configuracao] gravação falhou", {
      requestId,
      organization_id: orgId,
      erro: error.message,
    });
    return fail("internal_error", t("Não foi possível salvar a configuração."), 500, { requestId });
  }

  void audit({
    action: "pagamento.modulo_da_empresa_atualizado",
    actorUserId: authz.user.id,
    organizationId: orgId,
    resourceType: "organization",
    resourceId: orgId,
    requestId,
    metadata: { ativa },
  });
  return ok({ ativa }, { requestId });
}
