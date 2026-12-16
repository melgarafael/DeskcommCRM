/**
 * O CLIENTE QUE VOLTA (A16, parte 2): o consumidor de `lead.created` que, num
 * negócio nascido por RETOMADA, devolve a conversa calada do contato ao automático
 * e passa a conversa ao agente da etapa.
 *
 * ─── O que isto resolve ─────────────────────────────────────────────────────
 *
 * "Retomar como novo negócio" cria um card novo (`source = 'retomada'`) na etapa
 * de retorno, mas o silêncio da IA é da CONVERSA, não do card: se o contato foi
 * passado a uma pessoa e o card encerrado, a conversa continua calada para sempre
 * e o card novo não muda isso. E o agente da etapa (A15) só escuta
 * `lead.stage_changed`, que o nascimento do card não emite.
 *
 * ─── O que NÃO faz ──────────────────────────────────────────────────────────
 *
 * - Nada, a menos que o funil tenha ligado `settings.retomada.devolver_conversa`
 *   (desligado de fábrica).
 * - Não cria uma porta nova de devolução: usa `devolverAtendimentoAoAgente`, a
 *   mesma de toda devolução, que reconfere o contato "sempre humano" e recusa se
 *   alguém assumiu no meio (`expectedAssignee: null`).
 * - Não mexe em conversa com PESSOA no comando, contato "sempre humano" ou
 *   negócio que não nasceu por retomada: a decisão é `decidirLiberacaoDaConversa`,
 *   que na dúvida NÃO devolve.
 * - Não troca de agente por conta própria: a passagem é a do agente da etapa.
 */
import type { EventHandler, EventRow, HandlerResult } from "@/lib/event-log/dispatcher";
import { devolverAtendimentoAoAgente } from "@/lib/escalacao/retomada";
import { logger } from "@/lib/logger";
import { passarConversaParaOAgenteDaEtapa } from "@/lib/leads/agente-da-etapa.handler";
import {
  decidirLiberacaoDaConversa,
  devolverConversaNaRetomada,
} from "@/lib/leads/cliente-que-volta";
import { createAdminClient } from "@/lib/supabase/admin";

const KEY = "leads.cliente-que-volta";

/** Quem aparece na linha do tempo e na auditoria da devolução. */
const ATOR = { type: "webhook_source", id: "retomada:cliente-que-volta" } as const;

/** As mesmas conversas que contam como atendimento em curso no agente da etapa. */
const STATUS_ABERTOS = ["open", "pending", "claimed", "ai_handling"];

const resultado = (status: HandlerResult["status"], detail?: string): HandlerResult => ({
  consumer_key: KEY,
  status,
  detail,
});

function texto(valor: unknown): string | null {
  return typeof valor === "string" && valor.trim() ? valor : null;
}

async function handle(row: EventRow): Promise<HandlerResult> {
  const leadId = row.entity_id;
  if (!leadId) return resultado("skipped", "sem_negocio");

  const admin = createAdminClient();
  try {
    // ⚠️ Organização junto do id: o client é service-role e ignora RLS.
    const { data: lead, error: erroDoLead } = await admin
      .from("crm_leads")
      .select("contact_id, status, source, stage_id, pipeline_id")
      .eq("organization_id", row.organization_id)
      .eq("id", leadId)
      .maybeSingle();
    if (erroDoLead) throw erroDoLead;
    const negocio = lead as {
      contact_id: string | null;
      status: string | null;
      source: string | null;
      stage_id: string | null;
      pipeline_id: string | null;
    } | null;
    if (!negocio) return resultado("skipped", "negocio_nao_encontrado");
    // Barato primeiro: quase todo `lead.created` do sistema não é retomada.
    if (negocio.source !== "retomada") return resultado("skipped", "nao_e_retomada");
    if (!negocio.contact_id) return resultado("skipped", "negocio_sem_contato");
    const pipelineId = negocio.pipeline_id ?? texto(row.payload?.pipeline_id);
    const etapaId = negocio.stage_id ?? texto(row.payload?.stage_id);
    if (!pipelineId || !etapaId) return resultado("skipped", "sem_funil_ou_etapa");

    const { data: funil, error: erroDoFunil } = await admin
      .from("crm_pipelines")
      .select("settings")
      .eq("organization_id", row.organization_id)
      .eq("id", pipelineId)
      .maybeSingle();
    if (erroDoFunil) throw erroDoFunil;
    const opcaoLigada = devolverConversaNaRetomada(
      (funil as { settings: Record<string, unknown> | null } | null)?.settings ?? null,
    );
    if (!opcaoLigada) return resultado("skipped", "opcao_desligada");

    const { data: contatoData, error: erroDoContato } = await admin
      .from("contacts")
      .select("ai_opt_out, force_human")
      .eq("organization_id", row.organization_id)
      .eq("id", negocio.contact_id)
      .maybeSingle();
    // Falha de leitura vira `null`, que a decisão trata como "não devolve".
    const contato = erroDoContato
      ? null
      : ((contatoData as { ai_opt_out: boolean | null; force_human: boolean | null } | null) ?? null);

    const { data: conversas, error: erroDasConversas } = await admin
      .from("conversations")
      .select("id, status, assignee_kind, assigned_to_user_id, bot_silenced_until")
      .eq("organization_id", row.organization_id)
      .eq("contact_id", negocio.contact_id)
      .in("status", STATUS_ABERTOS);
    if (erroDasConversas) throw erroDasConversas;

    const agora = Date.now();
    let devolvidas = 0;
    let comAIA = 0;
    const motivos: string[] = [];
    for (const conversa of (conversas ?? []) as Array<{
      id: string;
      status: string | null;
      assignee_kind: string | null;
      assigned_to_user_id: string | null;
      bot_silenced_until: unknown;
    }>) {
      const decisao = decidirLiberacaoDaConversa({
        opcaoLigada,
        negocio: { source: negocio.source, status: negocio.status },
        contato,
        conversa,
        agora,
      });
      if (decisao.acao === "pular") {
        if (decisao.motivo === "ia_ja_ativa") comAIA += 1;
        motivos.push(decisao.motivo);
        continue;
      }
      const r = await devolverAtendimentoAoAgente(
        {
          supabase: admin,
          organizationId: row.organization_id,
          actor: ATOR,
          requestId: `cliente-que-volta:${row.id}`,
        },
        // Sem dono: a decisão foi tomada sobre a conversa SEM pessoa no comando. Se
        // alguém assumiu entre a leitura e aqui, a devolução recusa em vez de soltar
        // essa pessoa (mesma guarda do handoff técnico).
        { conversationId: conversa.id, expectedAssignee: null },
      );
      if (r.ok) devolvidas += 1;
      else motivos.push(`devolucao_recusada:${r.erro}`);
    }

    // A conversa que já estava com a IA também recebe o agente da etapa (o card
    // nasceu nela): é o que o A15 faria se o card tivesse MUDADO para esta etapa.
    if (devolvidas + comAIA === 0) {
      return resultado("skipped", `nada_a_devolver:${[...new Set(motivos)].join(",")}`);
    }
    const agente = await passarConversaParaOAgenteDaEtapa({
      ...row,
      payload: { ...(row.payload ?? {}), to_stage_id: etapaId, from_stage_id: null },
    });
    if (agente.status === "retry") return { ...agente, consumer_key: KEY, detail: `devolvidas=${devolvidas} ${agente.detail ?? ""}`.trim() };
    return resultado("ok", `devolvidas=${devolvidas} agente=${agente.status}:${agente.detail ?? ""}`);
  } catch (err) {
    logger.warn("cliente que volta: não foi possível devolver a conversa", {
      organization_id: row.organization_id,
      lead_id: leadId,
      error: err instanceof Error ? err.message.slice(0, 160) : String(err).slice(0, 160),
    });
    return resultado("error", "falha_ao_devolver_a_conversa");
  }
}

export const clienteQueVoltaHandler: EventHandler = {
  key: KEY,
  naOrgParada: "pula",
  events: ["lead.created"],
  handle,
};
