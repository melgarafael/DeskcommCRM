import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * PATCH /api/v1/attendants/availability/[user_id] — grava disponibilidade.
 *
 * Autz (spec 13 §5): o PRÓPRIO atendente muda a sua; manager+ muda de qualquer
 * membro da org. requireRole("agent") + checagem (user_id == auth.uid() OR
 * role>=manager). A RLS de attendant_availability (own OR manager) é backstop.
 *
 * Persistência do <AttendantStatusToggle> (spec 04 §8). A chave diz a INTENÇÃO
 * de quem atende ("estou de plantão"), e nada a desliga por conta própria: o
 * cron `attendant-heartbeat`, que marcava offline quem não pingasse em 15 min,
 * saiu no #720 — ele desligava justamente quem tinha acabado de se declarar
 * disponível. Quem limita o plantão passou a ser a jornada publicada, avaliada
 * na hora da pergunta (`estaDePlantao` em lib/routing/eligibility.ts); sem
 * jornada, a chave vale 24 horas.
 *
 * org_id de fonte confiável (activeOrg do cookie), NUNCA do body. Upsert por
 * unique(organization_id, user_id).
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { ok, fail } from "@/lib/api/wrappers";
import { ApiError } from "@/lib/api/types";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { roleAtLeast } from "@/lib/auth/types";
import { availabilityPatchSchema, validateRequest } from "@/lib/schemas";
import { createClient } from "@/lib/supabase/server";
import { traduzir } from "@/lib/i18n/dicionario";

export const dynamic = "force-dynamic";

const SELECT_COLS =
  "user_id, is_available, capacity, schedule, updated_at, pause_reason, paused_at";

export async function PATCH(
  req: NextRequest,
  ctx: { params: Promise<{ user_id: string }> },
): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const { user_id: targetUserId } = await ctx.params;

  const authz = await requireRole("agent", { requestId, resource: "attendant_availability" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const { user: authUser, org: activeOrg } = authz;

  const isSelf = targetUserId === authUser.id;
  const isManager = roleAtLeast(activeOrg.role, "manager");
  if (!isSelf && !isManager) {
    return fail(
      "forbidden_role",
      t("Só o próprio atendente ou um manager pode alterar esta disponibilidade."),
      403,
      { requestId },
    );
  }

  let input;
  try {
    input = await validateRequest(availabilityPatchSchema, req);
  } catch (err) {
    if (err instanceof ApiError) {
      return fail(err.code, err.message, err.status, {
        details: err.details as Record<string, unknown> | undefined,
        requestId,
      });
    }
    throw err;
  }

  const supabase = await createClient();

  // Manager alterando outro: alvo tem que ser membro da org (evita linha órfã;
  // a RLS permite manager inserir qualquer user_id da própria org).
  if (!isSelf) {
    const { data: member, error: memberErr } = await supabase
      .from("user_organizations")
      .select("user_id")
      .eq("organization_id", activeOrg.orgId)
      .eq("user_id", targetUserId)
      .is("revoked_at", null)
      .maybeSingle();
    if (memberErr) return fail("internal_error", memberErr.message, 500, { requestId });
    if (!member) return fail("not_found", t("Atendente não encontrado na organização."), 404, { requestId });
  }

  const now = new Date().toISOString();
  const patch: Record<string, unknown> = {
    organization_id: activeOrg.orgId,
    user_id: targetUserId,
    updated_at: now,
  };
  if (input.is_available !== undefined) patch.is_available = input.is_available;
  if (input.capacity !== undefined) patch.capacity = input.capacity;
  if (input.schedule !== undefined) patch.schedule = input.schedule;
  // Ausência (migration 9590): a coerência com o plantão é do GATILHO no banco
  // (motivo desliga `is_available`; ligá-lo apaga o motivo), não desta rota —
  // assim nenhum outro escritor de `attendant_availability` a contorna.
  if (input.pause_reason !== undefined) patch.pause_reason = input.pause_reason;
  // ⚠️ AQUI ESCREVIA-SE `last_heartbeat_at = now`, e a coluna ficou.
  //
  // Ela se chama "último sinal de vida" e registrava, na verdade, o CLIQUE na
  // chave — nunca houve emissor de presença nenhum no produto. Enquanto o cron
  // de auto-offline existia, esse carimbo era o que o derrubava 15 min depois;
  // com o cron fora, virou escrita que ninguém lê.
  //
  // Parou de ser escrita, e a coluna NÃO foi removida: se alguém construir um
  // emissor de presença de verdade, ela é o lugar — e limpa, sem carimbos de
  // clique se fingindo de batida. Remover pediria migration e fecharia essa
  // porta enquanto a decisão está aberta (ver o PR do plantão).

  const { data: row, error } = await supabase
    .from("attendant_availability")
    .upsert(patch, { onConflict: "organization_id,user_id" })
    .select(SELECT_COLS)
    .single();

  if (error) return fail("internal_error", error.message, 500, { requestId });

  void audit({
    action: "attendant.availability_changed",
    actorUserId: authUser.id,
    organizationId: activeOrg.orgId,
    resourceType: "attendant_availability",
    resourceId: targetUserId,
    requestId,
    metadata: {
      target_user_id: targetUserId,
      changed_by_self: isSelf,
      fields_changed: Object.keys(input),
      is_available: input.is_available ?? null,
      // O motivo é texto curto escolhido pela pessoa, não dado do cliente.
      pause_reason: input.pause_reason ?? null,
    },
  });

  return ok(row, { requestId });
}
