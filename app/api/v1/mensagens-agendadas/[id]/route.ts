/**
 * PATCH  /api/v1/mensagens-agendadas/[id] — edita um agendamento pendente
 *        (texto, horário e o que fazer com o número fora do ar).
 * DELETE /api/v1/mensagens-agendadas/[id] — cancela um agendamento pendente.
 *
 * As duas conferem pela SESSÃO que o agendamento é visível (a policy exige a
 * conversa visível) antes de escrever com o service role.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { audit } from "@/lib/audit";
import { ok, fail } from "@/lib/api/wrappers";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import {
  editarAgendamentoSchema,
  motivoRegraInvalida,
  proximoScheduledAtDaEdicao,
  regraDoCorpo,
} from "@/lib/agendamento-mensagem/schema";
import { conversaForaDoAlcance } from "@/lib/inbox/conversa-ao-alcance";
import { isMediaPathOwnedBy } from "@/lib/messaging/media/upload-validation";

export const dynamic = "force-dynamic";

/**
 * Filtro do UPDATE: o cron não está com o agendamento nas mãos. Editar ou cancelar
 * no meio do envio deixaria a linha dizendo uma coisa e a mensagem outra.
 */
function semEnvioEmCurso(): string {
  return `claimed_until.is.null,claimed_until.lt.${new Date().toISOString()}`;
}

type StoredSchedule = {
  conversation_id: string | null;
  scheduled_at: string;
  recorrencia: string;
  inicio_local: string | null;
  termino_local: string | null;
  intervalo_dias: number | null;
  tz: string | null;
};

/** O agendamento existe, é desta organização e a sessão enxerga a conversa dele? */
async function agendamentoVisivel(id: string, orgId: string, userId: string, requestId: string): Promise<StoredSchedule | "erro" | null> {
  const sessao = await createClient();
  const { data, error } = await sessao
    .from("mensagens_agendadas")
    .select("conversation_id, scheduled_at, recorrencia, inicio_local, termino_local, intervalo_dias, tz")
    .eq("id", id)
    .eq("organization_id", orgId)
    .maybeSingle();
  if (error) return "erro";
  if (!data?.conversation_id) return data;
  const fora = await conversaForaDoAlcance(
    sessao,
    { organizationId: orgId, actor: { type: "user", id: userId } },
    data.conversation_id,
    { requestId },
  );
  if (!fora) return data;
  return fora.status === 404 ? null : "erro";
}

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const denied = await requireSupportWrite();
  if (denied) return denied;
  const requestId = randomUUID();
  const auth = await requireRole("agent", { requestId, resource: "mensagens_agendadas" });
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  if (!z.uuid().safeParse(id).success) return fail("validation_failed", "id inválido.", 422, { requestId });

  const parsed = editarAgendamentoSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return fail("validation_failed", "Confira os campos do agendamento.", 422, {
      requestId,
      details: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    });
  }
  const v = parsed.data;
  const regra = regraDoCorpo(v);
  const motivo = motivoRegraInvalida(regra);
  if (motivo) return fail("validation_failed", "Confira a recorrência e as datas.", 422, { requestId, details: { motivo } });
  const proxima = proximoScheduledAtDaEdicao(regra);
  if (!proxima.ok) {
    return proxima.motivo === "serie_sem_proxima_ocorrencia"
      ? fail("validation_failed", "Esta repetição já terminou. Ajuste a data de término.", 422, { requestId, details: { motivo: proxima.motivo } })
      : fail("validation_failed", "Escolha um horário no futuro.", 422, { requestId, details: { motivo: proxima.motivo } });
  }

  const orgId = auth.org.orgId;
  const visivel = await agendamentoVisivel(id, orgId, auth.user.id, requestId);
  if (visivel === "erro") return fail("internal_error", "Erro ao ler o agendamento.", 500, { requestId });
  if (!visivel) return fail("not_found", "Agendamento não encontrado, já terminado ou saindo agora.", 404, { requestId });

  // Mesma régua do envio, conferida aqui: o anexo tem de ser um arquivo da
  // conversa DESTE agendamento. Sem isto, um caminho de outra conversa entraria
  // na linha e só falharia no horário, longe de quem editou.
  if (v.media_storage_path && !isMediaPathOwnedBy(v.media_storage_path, orgId, visivel.conversation_id ?? "")) {
    return fail("validation_failed", "O anexo não é desta conversa.", 422, {
      requestId,
      details: { motivo: "invalid_media_path" },
    });
  }

  // Editing the text must not rewind a series that already processed a skipped
  // local time under the previous daylight saving rules.
  const sameSeries =
    v.recorrencia !== "nenhuma" &&
    v.recorrencia === visivel.recorrencia &&
    v.inicio_local === visivel.inicio_local &&
    (v.termino_local ?? null) === visivel.termino_local &&
    (v.recorrencia !== "a_cada_n_dias" || v.intervalo_dias === visivel.intervalo_dias) &&
    v.tz === visivel.tz;
  const scheduledAt =
    sameSeries && Date.parse(visivel.scheduled_at) > Date.parse(proxima.scheduledAt)
      ? visivel.scheduled_at
      : proxima.scheduledAt;

  const { data, error } = await createAdminClient()
    .from("mensagens_agendadas")
    .update({
      title: v.title ?? null,
      body: v.body,
      media_storage_path: v.media_storage_path ?? null,
      media_filename: v.media_filename ?? null,
      media_mime: v.media_mime ?? null,
      media_size_bytes: v.media_size_bytes ?? null,
      scheduled_at: scheduledAt,
      recorrencia: v.recorrencia,
      intervalo_dias: v.recorrencia === "a_cada_n_dias" ? (v.intervalo_dias ?? null) : null,
      inicio_local: v.inicio_local,
      termino_local: v.termino_local ?? null,
      tz: v.tz,
      se_desconectado: v.se_desconectado,
      updated_at: new Date().toISOString(),
    })
    .eq("id", id)
    .eq("organization_id", orgId)
    .eq("status", "agendada")
    .eq("scheduled_at", visivel.scheduled_at)
    .or(semEnvioEmCurso())
    .select("id, scheduled_at, status")
    .maybeSingle();
  if (error) return fail("internal_error", "Não consegui salvar a edição.", 500, { requestId });
  if (!data) return fail("not_found", "Agendamento não encontrado, já terminado ou saindo agora.", 404, { requestId });

  void audit({
    action: "scheduled_message.updated",
    organizationId: orgId,
    actorUserId: auth.user.id,
    resourceType: "mensagens_agendadas",
    resourceId: id,
    requestId,
    metadata: { scheduled_at: scheduledAt, recorrencia: v.recorrencia },
  });
  return ok(data, { requestId });
}

export async function DELETE(_req: NextRequest, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const denied = await requireSupportWrite();
  if (denied) return denied;
  const requestId = randomUUID();
  const auth = await requireRole("agent", { requestId, resource: "mensagens_agendadas" });
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  if (!z.uuid().safeParse(id).success) return fail("validation_failed", "id inválido.", 422, { requestId });

  const orgId = auth.org.orgId;
  const visivel = await agendamentoVisivel(id, orgId, auth.user.id, requestId);
  if (visivel === "erro") return fail("internal_error", "Erro ao ler o agendamento.", 500, { requestId });
  if (!visivel) return fail("not_found", "Agendamento não encontrado, já terminado ou saindo agora.", 404, { requestId });

  const { data, error } = await createAdminClient()
    .from("mensagens_agendadas")
    .update({ status: "cancelada", motivo: "cancelada_pelo_atendente", updated_at: new Date().toISOString() })
    .eq("id", id)
    .eq("organization_id", orgId)
    .eq("status", "agendada")
    .or(semEnvioEmCurso())
    .select("id");
  if (error) return fail("internal_error", "Não consegui cancelar o agendamento.", 500, { requestId });
  if (!data?.length) return fail("not_found", "Agendamento não encontrado, já terminado ou saindo agora.", 404, { requestId });

  void audit({
    action: "scheduled_message.cancelled",
    organizationId: orgId,
    actorUserId: auth.user.id,
    resourceType: "mensagens_agendadas",
    resourceId: id,
    requestId,
  });
  return ok({ id, status: "cancelada" }, { requestId });
}
