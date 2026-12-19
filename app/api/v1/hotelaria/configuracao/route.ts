/**
 * PATCH /api/v1/hotelaria/configuracao — liga ou desliga a hotelaria NESTA
 * empresa (`settings.hotelaria.ativa`). T6 de
 * docs/superpowers/plans/2026-12-03-hotelaria.md.
 *
 * - Admin, por sessão (molde `app/actions/settings/definir-ouvidoria.ts`).
 * - LIGAR exige o módulo instalado no servidor: sem ele as tabelas nem existem.
 *   DESLIGAR segue livre, para nenhuma empresa ficar presa com a chave ligada.
 * - `settings` é jsonb COMPARTILHADO: ler, mesclar no nível da chave e gravar.
 *   Um `update({ settings: { hotelaria } })` apagaria `branding`, `crm` e o resto.
 * - Desligar esconde tudo e não apaga nada (hotéis, reservas e regras ficam).
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { traduzir } from "@/lib/i18n/dicionario";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { logger } from "@/lib/logger";
import { HOTELARIA_CHAVE } from "@/lib/schemas/settings";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const corpoSchema = z.strictObject({ ativa: z.boolean() });

export async function PATCH(req: NextRequest): Promise<Response> {
  const negado = await requireSupportWrite();
  if (negado) return negado;
  const requestId = randomUUID();
  const authz = await requireRole("admin", { requestId, resource: "hotelaria_configuracao" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const orgId = authz.org.orgId;

  const corpo = corpoSchema.safeParse(await req.json().catch(() => null));
  if (!corpo.success) return fail("validation_failed", t("Dados inválidos."), 422, { requestId });
  const { ativa } = corpo.data;

  const admin = createAdminClient();
  if (ativa && !(await moduloLigado(admin, "hotelaria", orgId))) {
    return fail("not_found", t("O módulo de hotelaria não está instalado neste servidor."), 404, { requestId });
  }

  const { data: atual, error: erroDeLeitura } = await admin
    .from("organizations")
    .select("settings")
    .eq("id", orgId)
    .maybeSingle();
  if (erroDeLeitura || !atual) {
    logger.error("[hotelaria.configuracao] leitura das configurações falhou", {
      requestId,
      organization_id: orgId,
      erro: erroDeLeitura?.message ?? "organização não encontrada",
    });
    return fail("internal_error", t("Não foi possível salvar a configuração."), 500, { requestId });
  }
  const settings = ((atual as { settings?: unknown }).settings ?? {}) as Record<string, unknown>;
  const anterior = settings[HOTELARIA_CHAVE];
  const daHotelaria = anterior && typeof anterior === "object" && !Array.isArray(anterior) ? anterior : {};

  const { error } = await admin
    .from("organizations")
    .update({ settings: { ...settings, [HOTELARIA_CHAVE]: { ...daHotelaria, ativa } } })
    .eq("id", orgId);
  if (error) {
    logger.error("[hotelaria.configuracao] gravação falhou", { requestId, organization_id: orgId, erro: error.message });
    return fail("internal_error", t("Não foi possível salvar a configuração."), 500, { requestId });
  }

  void audit({
    action: "hotelaria.settings_updated",
    actorUserId: authz.user.id,
    organizationId: orgId,
    resourceType: "organization",
    resourceId: orgId,
    requestId,
    metadata: { ativa },
  });
  return ok({ ativa }, { requestId });
}
