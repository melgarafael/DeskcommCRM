import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { seSetoresDesligado } from "@/lib/atendimento/setores-modulo";
import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { extractBearer } from "@/lib/mcp/auth";
import { requireRole } from "@/lib/auth/require-role";
import { mfaEmDivida } from "@/lib/auth/server";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createClient } from "@/lib/supabase/server";
import { ok, fail } from "@/lib/api/wrappers";
import { channelRoutingPatchSchema } from "@/lib/schemas/routing";
import { loadChannelRoutingSettings } from "@/lib/routing/channel-policies";
import { audit } from "@/lib/audit";
export const dynamic = "force-dynamic";

/**
 * GET aceita sessão (como sempre) OU Bearer `dsk_…` (`config:read`, papel admin
 * via `tokenRole`). A sessão segue IDÊNTICA: `allowPlatformAdmin: "leitura"` e a
 * prova de MFA (`mfaEmDivida`). Só o ramo do token é novo, e a organização dele
 * vem da linha do token, nunca da query. O PATCH fica só de sessão
 * (`fn_set_channel_routing` exige `auth.uid()`).
 */
async function responder(
  obterDb: () => Promise<SupabaseClient>,
  organizationId: string,
  requestId: string,
): Promise<Response> {
  try {
    return ok(await loadChannelRoutingSettings(await obterDb(), organizationId), { requestId });
  } catch { return fail("internal_error", "Não foi possível carregar os responsáveis. Tente novamente.", 500, { requestId }); }
}

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  if (extractBearer(req.headers.get("authorization"))) {
    const authz = await resolveAuthDual(req, {
      requestId,
      resource: "settings_routing",
      role: "manager",
      scope: "config:read",
      tokenRole: "admin",
    });
    if (!authz.ok) return authz.response;
    const teto = await tetoDeEscritaDoToken(authz, "settings.routing_channels", requestId);
    if (teto) return teto;
    return responder(async () => authz.supabase, authz.organizationId, requestId);
  }
  const auth = await requireRole("manager", { requestId, resource: "settings_routing", allowPlatformAdmin: "leitura" });
  if (!auth.ok) return auth.response;
  if (await mfaEmDivida()) return fail("mfa_required", "Confirme a verificação em duas etapas.", 403, { requestId });
  return responder(() => createClient(), auth.org.orgId, requestId);
}

export async function PATCH(req: Request): Promise<Response> {
  const denied = await requireSupportWrite(); if (denied) return denied;
  const requestId = randomUUID();
  const auth = await requireRole("manager", { requestId, resource: "settings_routing", allowPlatformAdmin: true });
  if (!auth.ok) return auth.response;
  if (await mfaEmDivida()) return fail("mfa_required", "Confirme a verificação em duas etapas.", 403, { requestId });
  const parsed = channelRoutingPatchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return fail("validation_failed", "Confira o canal e os responsáveis selecionados.", 422, { requestId });
  const db = await createClient();
  // Regra POR NÚMERO (#2331): o modo e o destino padrão viajam na MESMA gravação
  // dos responsáveis — é uma tela, um botão. Omitir = gravar sem regra própria
  // (herda a organização), que é o que a tela antiga fazia.
  const distribution_mode = parsed.data.distribution_mode ?? null;
  const default_assignee_user_id = parsed.data.default_assignee_user_id ?? null;
  const args = {
    p_org: auth.org.orgId, p_channel: parsed.data.channel_session_id,
    p_users: parsed.data.user_ids,
    p_mode: distribution_mode, p_default_assignee: default_assignee_user_id,
  };
  // Fila de entrada do número (ADR-0008, D1): só viaja quando a tela manda o
  // campo. Com o módulo `setores` desligado o campo não existe — 404, como em
  // toda rota de setor. Quem pode gravá-lo (admin) e a fila sem atendente são
  // recusados na própria RPC, na mesma transação da regra do número.
  const sector_id = parsed.data.reset ? undefined : parsed.data.sector_id;
  if (sector_id !== undefined) {
    const desligado = await seSetoresDesligado(requestId);
    if (desligado) return desligado;
  }
  const { data, error } = sector_id !== undefined
    ? await db.rpc("fn_set_channel_routing_with_sector", { ...args, p_sector: sector_id })
    : await db.rpc("fn_set_channel_routing", { ...args, p_reset: parsed.data.reset });
  if (error) {
    if (error.code === "P0002") return fail("not_found", "Canal não encontrado.", 404, { requestId });
    if (error.code === "22023" && error.message === "routing_invalid_sector") return fail("validation_failed", "Selecione um setor desta organização.", 422, { requestId });
    if (error.code === "22023" && error.message === "routing_sector_without_members") return fail("validation_failed", "Esta fila ainda não tem atendentes.", 422, { requestId });
    if (error.code === "22023") return fail("validation_failed", "A equipe mudou. Atualize a página e selecione novamente.", 422, { requestId });
    if (error.code === "42501") return fail("forbidden", "Esta sessão não pode alterar os responsáveis.", 403, { requestId });
    return fail("internal_error", "Não foi possível salvar. Tente novamente.", 500, { requestId });
  }
  // "Esperar a IA qualificar antes de distribuir" (#3966, doc 311): opção do
  // NÚMERO, desligada de fábrica. Gravada por RPC própria, DEPOIS da regra do
  // número (ela precisa existir), e só quando o corpo traz o campo — omitir
  // preserva o que valia, para a tela antiga não desligar ninguém por omissão.
  // (#5381) O reset NÃO grava espera: o de gestor a preserva no banco e o de
  // admin a apaga com a linha. O valor que fica é relido logo abaixo.
  const ai_wait_minutes = parsed.data.reset ? undefined : parsed.data.ai_wait_minutes;
  if (!parsed.data.reset && ai_wait_minutes !== undefined) {
    const { error: esperaErr } = await db.rpc("fn_set_channel_ai_wait", {
      p_org: auth.org.orgId, p_channel: parsed.data.channel_session_id, p_minutes: ai_wait_minutes,
    });
    if (esperaErr) {
      if (esperaErr.code === "42501") return fail("forbidden", "Esta sessão não pode alterar os responsáveis.", 403, { requestId });
      if (esperaErr.code === "22023") return fail("validation_failed", "Confira o prazo de espera pela IA deste número.", 422, { requestId });
      return fail("internal_error", "Os responsáveis foram salvos, mas o prazo de espera pela IA não. Tente novamente.", 500, { requestId });
    }
  }
  // (#5381) O reset de gestor PRESERVA a espera e a fila; o de admin apaga a
  // linha e as duas vão junto. A RPC não as devolve, então a resposta relê a
  // linha — sem isso a tela fica com o valor de antes até recarregar.
  let preservado: { ai_wait_minutes: number | null; sector_id: string | null } | null = null;
  if (parsed.data.reset) {
    const { data: linha, error: linhaErr } = await db.from("channel_routing_policies")
      .select("ai_wait_minutes, sector_id")
      .eq("organization_id", auth.org.orgId).eq("channel_session_id", parsed.data.channel_session_id)
      .maybeSingle();
    if (linhaErr) return fail("internal_error", "O número voltou a usar a organização, mas não foi possível recarregar a regra. Atualize a página.", 500, { requestId });
    preservado = { ai_wait_minutes: linha?.ai_wait_minutes ?? null, sector_id: linha?.sector_id ?? null };
  }
  void audit({ action: "routing.config_changed", actorUserId: auth.user.id, organizationId: auth.org.orgId,
    resourceType: "channel_session", resourceId: parsed.data.channel_session_id, requestId,
    metadata: { user_ids: parsed.data.user_ids, reset: parsed.data.reset,
      distribution_mode, default_assignee_user_id,
      ...(sector_id !== undefined ? { sector_id } : {}),
      ...(ai_wait_minutes !== undefined ? { ai_wait_minutes } : {}) } });
  if (preservado && data && typeof data === "object") return ok({ ...(data as Record<string, unknown>), ...preservado }, { requestId });
  return ok(ai_wait_minutes !== undefined && data && typeof data === "object"
    ? { ...(data as Record<string, unknown>), ai_wait_minutes } : data, { requestId });
}
