import "server-only";
import { z } from "zod";
import { pausarIaHandler } from "@/app/api/v1/conversations/[id]/_handler";
import { devolverAtendimentoAoAgente } from "@/lib/escalacao/retomada";
import { audit } from "@/lib/audit";
import { requireSupportWrite } from "@/lib/impersonate/support";
import {
  agendaRetornoNoCrm,
  cancelaRetornoNoCrm,
  criaRetornoDbSupabase,
} from "@/lib/followup/retorno-crm";
import { enrollFollowupFlow } from "@/lib/followup/enroll";
import { propoeReativacao } from "@/lib/leads/reactivation";
import { createAdminClient } from "@/lib/supabase/admin";
import type { ContextoPlano } from "./preparar-plano";
import { exigirRegistro as exigir, lerNegocio, negado } from "./leitura-do-registro";
import { conversaVisivel } from "./fila-do-operador";
import { autorizarOperacao, fichaVisivel, revisarOperacao } from "./revisao-da-operacao";
import { reciboDaOperacao } from "../recibo-do-operador";
import type { PassoOperacao } from "./operacao-ia-schema";

export async function gravarOperacao(
  c: ContextoPlano,
  p: PassoOperacao,
  antes: () => Promise<void>,
) {
  exigir(!(await requireSupportWrite()), negado);
  const auth = await revisarOperacao(c, p);
  const e = p.efeito,
    actor = { type: "user" as const, id: c.usuario, role: auth.org.role };
  const autoria = { organizationId: c.org, actorUserId: c.usuario, requestId: p.operacao };
  await antes();
  if ("canal" in e) {
    if (e.acao === "pausar_ia") {
      await pausarIaHandler(c.db, { organization_id: c.org, actor, requestId: p.operacao }, p.id);
    } else {
      // A sessão humana aprovou este dono. A troca nativa também confere o dono sob trava.
      const r = await devolverAtendimentoAoAgente(
        { supabase: c.db, organizationId: c.org, actor, requestId: p.operacao },
        { conversationId: p.id, expectedAssignee: e.dono, limparClassificacaoDaIa: true },
      );
      exigir(r.ok, "A retomada foi recusada. Confira a conversa e as permissões do contato.");
    }
    return;
  }
  const admin = createAdminClient();
  if (e.acao === "iniciar_fluxo") {
    const r = await enrollFollowupFlow(admin, {
      ...autoria,
      pointerId: e.fluxo.id,
      contactId: p.fichaId,
      expectedVersionId: e.fluxo.versao,
    });
    exigir(r.ok, r.ok || r.status >= 500 ? "Confira os canais e a inscrição no CRM." : r.message);
    return;
  }
  if (e.acao === "sugerir_reativacao") {
    const r = await propoeReativacao(admin, {
      organizationId: c.org,
      leadId: p.id,
      coldHours: e.horas,
    });
    exigir(r, "Confira a situação do negócio e se já há proposta pendente.");
    await audit({
      ...autoria,
      action: "lead.reactivation_proposed",
      resourceType: "crm_lead",
      resourceId: p.id,
      metadata: { proposta_id: r.id, via: "assistente" },
    });
    return;
  }
  const deps = { admin, orgId: c.org, actor, requestId: p.operacao };
  const r =
    e.acao === "agendar_retorno"
      ? await agendaRetornoNoCrm(
          deps,
          { contactId: p.fichaId },
          { motivo: e.motivo, promessa: e.promessa, prometidoPara: e.quando },
        )
      : await cancelaRetornoNoCrm(deps, e.retorno, { motivo: e.motivo });
  exigir(r.ok, "Confira o horário e os retornos já agendados desta pessoa.");
  await audit({
    ...autoria,
    action: e.acao === "agendar_retorno" ? "followup.scheduled" : "followup.cancelled",
    resourceType: "cron_job",
    resourceId: r.retorno.id,
    metadata: { contact_id: p.fichaId, via: "assistente" },
  });
}
export async function conferirOperacao(c: ContextoPlano, p: PassoOperacao) {
  const e = p.efeito;
  await autorizarOperacao(c, e);
  const contato = await fichaVisivel(c, p.fichaId);
  if ("canal" in e) {
    const v = await conversaVisivel(c, p.id);
    exigir(!v.is_group && v.contact_id === p.fichaId);
    const pausa = e.acao === "pausar_ia";
    const recibo = await reciboDaOperacao(
      c,
      p.operacao,
      "conversation",
      pausa ? "conversation.ai_paused" : "ai.reactivated_by_agent",
      p.id,
    );
    if (pausa)
      exigir(
        v.bot_silenced_until === "infinity" && v.assigned_to_user_id === (e.dono ?? c.usuario),
      );
    else
      exigir(
        v.assigned_to_user_id === null &&
          v.bot_silenced_until === null &&
          !contato.force_human &&
          v.assignee_kind === "ai",
      );
    return recibo;
  }
  const admin = createAdminClient();
  if (e.acao === "iniciar_fluxo") {
    const recibo = await reciboDaOperacao(
      c,
      p.operacao,
      "followup_enrollment",
      "followup_enrollment.created",
    );
    const { data } = await admin
      .from("followup_enrollments")
      .select("status")
      .eq("organization_id", c.org)
      .eq("id", recibo.id)
      .eq("pointer_id", e.fluxo.id)
      .eq("version_id", e.fluxo.versao)
      .eq("contact_id", p.fichaId)
      .maybeSingle()
      .throwOnError();
    exigir(data && ["active", "waiting_reply", "completed"].includes(data.status));
    return recibo;
  }
  if (e.acao === "sugerir_reativacao") {
    const lead = await lerNegocio(c, p.id);
    exigir(lead.contact_id === p.fichaId);
    const { data: r } = await admin
      .from("api_audit_log")
      .select("metadata,created_at")
      .eq("organization_id", c.org)
      .eq("actor_user_id", c.usuario)
      .eq("request_id", p.operacao)
      .eq("resource_type", "crm_lead")
      .eq("resource_id", p.id)
      .eq("action", "lead.reactivation_proposed")
      .maybeSingle()
      .throwOnError();
    exigir(r);
    const { proposta_id } = z.object({ proposta_id: z.uuid() }).parse(r.metadata);
    const { data } = await admin
      .from("crm_lead_reactivations")
      .select("status")
      .eq("organization_id", c.org)
      .eq("lead_id", p.id)
      .eq("id", proposta_id)
      .maybeSingle()
      .throwOnError();
    exigir(data?.status === "pending");
    return { id: proposta_id, versao: r.created_at };
  }
  const recibo = await reciboDaOperacao(
    c,
    p.operacao,
    "cron_job",
    e.acao === "agendar_retorno" ? "followup.scheduled" : "followup.cancelled",
    e.acao === "cancelar_retorno" ? e.retorno : undefined,
  );
  const r = await criaRetornoDbSupabase(admin).buscaPorId(c.org, recibo.id);
  exigir(r?.contactId === p.fichaId);
  if (e.acao === "agendar_retorno")
    exigir(
      r.situacao === "agendado" &&
        r.prometidoPara === e.quando &&
        r.promessa === e.promessa &&
        r.motivo === e.motivo,
    );
  else
    exigir(
      r.situacao === "cancelado" && r.motivoDoCancelamento === e.motivo && r.quando === e.quando,
    );
  return recibo;
}
