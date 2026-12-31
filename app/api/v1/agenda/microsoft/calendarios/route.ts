/**
 * As agendas do Outlook de QUEM ESTÁ LOGADO e quais delas bloqueiam horário.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { temPermissaoDeEscrita } from "@/lib/agenda/microsoft/oauth";
import { PROVEDOR_MICROSOFT } from "@/lib/agenda/tipos";
import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { traduzir } from "@/lib/i18n/dicionario";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export async function GET() {
  const requestId = randomUUID();
  const auth = await requireRole("agent", { requestId, resource: "agenda" });
  if (!auth.ok) return auth.response;
  const t = (texto: string) => traduzir(texto, auth.user.idioma);
  const db = await createClient();
  const org = auth.org.orgId;
  const falha = () => fail("internal_error", t("Não foi possível carregar suas agendas."), 500, { requestId });

  const { data: connections, error } = await db
    .from("calendar_connections")
    .select("id,account_email,status,last_sync_error,scopes")
    .eq("organization_id", org)
    .eq("user_id", auth.user.id)
    .eq("provider", PROVEDOR_MICROSOFT)
    .neq("status", "disconnected")
    .order("account_email");
  if (error) return falha();
  if (!connections?.length) return ok({ connections: [], calendars: [], conflicts: [] }, { requestId });

  const { data: calendars, error: erroDasAgendas } = await db
    .from("calendar_connection_calendars")
    .select(
      "id,connection_id,name,is_primary,counts_for_conflicts,last_sync_at,sync_error,outlook_editable,outlook_destination",
    )
    .eq("organization_id", org)
    .eq("available", true)
    .in("connection_id", connections.map((c) => c.id))
    .order("name");
  if (erroDasAgendas) return falha();
  const { data: vinculos, error: erroDosVinculos } = await db
    .from("calendar_appointment_outlook")
    .select("appointment_id,conflict_details,resolution,calendar_appointments(title)")
    .eq("organization_id", org)
    .eq("state", "conflict")
    .in("connection_id", connections.map((c) => c.id))
    .limit(50);
  if (erroDosVinculos) return falha();
  return ok(
    {
      connections: connections.map(({ scopes, ...c }) => ({
        ...c,
        pode_escrever: temPermissaoDeEscrita(scopes ?? []),
      })),
      calendars: calendars ?? [],
      conflicts: vinculos ?? [],
    },
    { requestId },
  );
}

const escolha = z.union([
  z.object({ calendar_id: z.uuid(), counts_for_conflicts: z.boolean() }).strict(),
  // `null` desliga: nenhum compromisso novo vai para o Outlook.
  z.object({ destination_calendar_id: z.uuid().nullable() }).strict(),
  z.object({ appointment_id: z.uuid(), resolution: z.enum(["crm", "outlook"]) }).strict(),
]);

export async function PATCH(req: Request) {
  const denied = await requireSupportWrite();
  if (denied) return denied;
  const requestId = randomUUID();
  const auth = await requireRole("agent", { requestId, resource: "agenda" });
  if (!auth.ok) return auth.response;
  const t = (texto: string) => traduzir(texto, auth.user.idioma);
  const lido = escolha.safeParse(await req.json().catch(() => null));
  if (!lido.success) return fail("validation_failed", t("Confira as agendas escolhidas."), 422, { requestId });

  // Service role (a tabela não aceita escrita da sessão): a posse é conferida
  // aqui — agenda desta organização, de uma conexão Outlook de quem pediu.
  const admin = createAdminClient();
  const org = auth.org.orgId;
  const { data: minhas, error } = await admin
    .from("calendar_connections")
    .select("id")
    .eq("organization_id", org)
    .eq("user_id", auth.user.id)
    .eq("provider", PROVEDOR_MICROSOFT)
    .neq("status", "disconnected");
  if (error) return fail("internal_error", t("Não foi possível salvar."), 500, { requestId });
  const ids = (minhas ?? []).map((c) => c.id);
  if (!ids.length) return fail("not_found", t("Agenda não encontrada."), 404, { requestId });

  const registrar = (resourceType: string, alvo: { id: string }, metadata: Record<string, unknown>) =>
    void audit({
      action: "agenda.microsoft.selecao_atualizada",
      organizationId: org,
      actorUserId: auth.user.id,
      resourceType,
      resourceId: alvo.id,
      requestId,
      metadata,
    });

  if ("destination_calendar_id" in lido.data) {
    const destino = lido.data.destination_calendar_id;
    const { error: recusa } = await admin.rpc("fn_microsoft_set_destination", {
      p_org: org,
      p_user: auth.user.id,
      p_calendar: destino,
    });
    if (recusa?.message.includes("microsoft_google_destination_exists"))
      return fail(
        "conflict",
        t("Seus compromissos já vão para o Google. Com os dois, o cliente receberia dois convites."),
        409,
        { requestId },
      );
    if (recusa?.message.includes("microsoft_calendar_unavailable") || recusa?.message.includes("microsoft_destination_unavailable"))
      return fail("not_found", t("Essa agenda não pode receber compromissos. Reconecte a conta e tente de novo."), 404, { requestId });
    if (recusa) return fail("internal_error", t("Não foi possível salvar."), 500, { requestId });
    registrar("calendar_connection_calendars", { id: destino ?? ids[0]! }, { destino });
    return ok({ saved: true }, { requestId });
  }

  if ("appointment_id" in lido.data) {
    const { data: resolvido, error: erroAoResolver } = await admin
      .from("calendar_appointment_outlook")
      .update({ resolution: lido.data.resolution, next_attempt_at: new Date().toISOString() })
      .eq("organization_id", org)
      .eq("appointment_id", lido.data.appointment_id)
      .eq("state", "conflict")
      .in("connection_id", ids)
      .select("appointment_id")
      .maybeSingle();
    if (erroAoResolver) return fail("internal_error", t("Não foi possível salvar."), 500, { requestId });
    if (!resolvido) return fail("not_found", t("Esse conflito não existe mais."), 404, { requestId });
    registrar("calendar_appointments", { id: resolvido.appointment_id }, { escolha: lido.data.resolution });
    return ok({ saved: true }, { requestId });
  }

  const { data: alterada, error: erroAoGravar } = await admin
    .from("calendar_connection_calendars")
    .update({
      counts_for_conflicts: lido.data.counts_for_conflicts,
      // Marcar de novo exige leitura nova: sem cobertura antiga valendo como atual.
      sync_coverage: null,
      sync_next_attempt_at: new Date().toISOString(),
    })
    .eq("organization_id", org)
    .eq("id", lido.data.calendar_id)
    .eq("available", true)
    .in("connection_id", ids)
    .select("id")
    .maybeSingle();
  if (erroAoGravar) return fail("internal_error", t("Não foi possível salvar."), 500, { requestId });
  if (!alterada) return fail("not_found", t("Agenda não encontrada."), 404, { requestId });

  registrar("calendar_connection_calendars", alterada, {
    counts_for_conflicts: lido.data.counts_for_conflicts,
  });
  return ok({ saved: true }, { requestId });
}
