/**
 * O AGENTE DA ETAPA (A15, migration 9645): quando um negócio ENTRA numa etapa que
 * tem agente (`crm_stages.agent_id`), a conversa do contato passa para esse
 * agente, a partir da próxima mensagem do cliente.
 *
 * ─── O que isto resolve ─────────────────────────────────────────────────────
 *
 * Cada etapa do funil é uma fase da venda com uma conversa diferente (acolher,
 * qualificar, acompanhar). O agente de IA era escolhido só pelo roteador, que lê
 * o ASSUNTO da mensagem — dois agentes do mesmo assunto nunca se revezam, e mover
 * o card não mudava quem fala. Aqui a etapa escolhe quem fala.
 *
 * ─── Não é um caminho novo de troca ─────────────────────────────────────────
 *
 * A troca é a passagem que já existe (`transferirAgenteDaConversa`): ela valida
 * roteador, sticky, campanha, agente pausado e membro do roteador, e grava a
 * decisão em `ai_router_decisions` (motivo `regra_de_automacao`). Toda recusa dela
 * vira `skipped` AQUI, com o código no detalhe — mover um card nunca dá erro por
 * causa de um número sem roteador.
 *
 * ─── Três travas que são decisão de produto ─────────────────────────────────
 *
 *  1. Conversa com PESSOA ou com a IA SILENCIADA não troca de agente: quem
 *     assumiu (ou pediu silêncio) decidiu que a IA não fala ali, e um agente novo
 *     falando por cima seria exatamente o contrário.
 *  2. A troca só vale a partir da PRÓXIMA mensagem do cliente (é o que a passagem
 *     faz): nada é dito ao cliente na hora.
 *  3. ⚠️ ESPERA O TURNO TERMINAR. O fim de todo turno roteado regrava
 *     `conversations.active_ai_agent_id` com o agente que acabou de falar
 *     (`inbound-turn.ts`, depois da resposta). Se o próprio agente moveu o card
 *     DENTRO do turno e a passagem acontecesse antes do fim, o fim do turno a
 *     desfaria em silêncio. Enquanto houver turno rodando para o contato o
 *     consumidor devolve `retry` (sem contar tentativa) e volta em 30 s; passado
 *     `TETO_DA_ESPERA_MS` ele desiste com um `skipped` explícito, em vez de girar
 *     para sempre atrás de um job travado.
 */
import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import {
  TransferenciaDeAgenteRecusada,
  transferirAgenteDaConversa,
} from "@/lib/agent-engine/agent/transferir-agente";
import type { EventHandler, EventRow, HandlerResult } from "@/lib/event-log/dispatcher";
import { logger } from "@/lib/logger";
import { instanteDoBanco } from "@/lib/tempo/agora";
import { createAdminClient } from "@/lib/supabase/admin";

const KEY = "leads.agente-da-etapa";

/** De quanto em quanto tempo volta a perguntar se o turno do contato já terminou. */
export const ESPERA_ENTRE_TENTATIVAS_MS = 30_000;
/** Depois disto o evento é descartado: um turno que dura mais não está só atendendo. */
export const TETO_DA_ESPERA_MS = 10 * 60_000;

/** Conversas que ainda estão em atendimento — as mesmas que contam como carga do atendente. */
const STATUS_ABERTOS = ["open", "pending", "claimed", "ai_handling"];

const resultado = (status: HandlerResult["status"], detail?: string): HandlerResult => ({
  consumer_key: KEY,
  status,
  detail,
});

interface ConversaDoContato {
  id: string;
  assignee_kind: string | null;
  assigned_to_user_id: string | null;
  bot_silenced_until: string | null;
}

/** A IA está calada nesta conversa (`infinity` ou um instante no futuro)? */
function iaSilenciada(ate: unknown, agora: number): boolean {
  if (ate === null || ate === undefined) return false;
  // O driver devolve `Date` ou texto, conforme o parser do pool: `instanteDoBanco`
  // trata os dois e devolve `null` para o que não é um instante.
  const instante = instanteDoBanco(ate);
  // `infinity` não é uma data: é o silêncio sem prazo do assumir/atribuir/transferir.
  return instante === null ? true : new Date(instante).getTime() > agora;
}

function texto(valor: unknown): string | null {
  return typeof valor === "string" && valor.trim() ? valor : null;
}

/**
 * A passagem em si, exportada para o consumidor do cliente que volta
 * (`cliente-que-volta.handler.ts`): o negócio da retomada NASCE na etapa (evento
 * `lead.created`, sem `lead.stage_changed`), então este consumidor, que escuta só
 * o movimento, nunca é acionado por ele. Quem chama monta a linha com
 * `payload.to_stage_id`.
 */
export async function passarConversaParaOAgenteDaEtapa(row: EventRow): Promise<HandlerResult> {
  return handle(row);
}

async function handle(row: EventRow): Promise<HandlerResult> {
  const leadId = row.entity_id;
  const etapaId = texto(row.payload?.to_stage_id);
  if (!leadId || !etapaId) return resultado("skipped", "sem_etapa_de_destino");
  if (texto(row.payload?.from_stage_id) === etapaId) return resultado("skipped", "mesma_etapa");

  const admin = createAdminClient();
  try {
    // ⚠️ Organização junto do id: o client é service-role e ignora RLS.
    const { data: etapa, error: erroDaEtapa } = await admin
      .from("crm_stages")
      .select("agent_id")
      .eq("organization_id", row.organization_id)
      .eq("id", etapaId)
      .maybeSingle();
    if (erroDaEtapa) throw erroDaEtapa;
    const agenteId = (etapa as { agent_id: string | null } | null)?.agent_id ?? null;
    if (!agenteId) return resultado("skipped", "etapa_sem_agente");

    const { data: lead, error: erroDoLead } = await admin
      .from("crm_leads")
      .select("contact_id, status")
      .eq("organization_id", row.organization_id)
      .eq("id", leadId)
      .maybeSingle();
    if (erroDoLead) throw erroDoLead;
    const negocio = lead as { contact_id: string | null; status: string | null } | null;
    if (!negocio?.contact_id) return resultado("skipped", "negocio_sem_contato");
    // Ganho e perdido não recebem agente: a conversa acabou de fechar.
    if (negocio.status !== "open") return resultado("skipped", "negocio_encerrado");

    const { data: conversas, error: erroDasConversas } = await admin
      .from("conversations")
      .select("id, assignee_kind, assigned_to_user_id, bot_silenced_until")
      .eq("organization_id", row.organization_id)
      .eq("contact_id", negocio.contact_id)
      .in("status", STATUS_ABERTOS);
    if (erroDasConversas) throw erroDasConversas;

    const agora = Date.now();
    const daIA = ((conversas ?? []) as ConversaDoContato[]).filter(
      (c) =>
        c.assignee_kind !== "user" &&
        c.assigned_to_user_id === null &&
        !iaSilenciada(c.bot_silenced_until, agora),
    );
    if (daIA.length === 0) return resultado("skipped", "sem_conversa_com_a_ia");

    const pool = getRequestPool();

    // ⚠️ Espera o turno terminar (trava 3 do cabeçalho).
    const { rows: rodando } = await pool.query(
      `select 1 from job_queue
        where organization_id = $1 and contact_id = $2 and status = 'running'
        limit 1`,
      [row.organization_id, negocio.contact_id],
    );
    if (rodando.length > 0) {
      const emitido = instanteDoBanco(row.created_at);
      const emitidoEm = emitido === null ? Number.NaN : new Date(emitido).getTime();
      if (Number.isFinite(emitidoEm) && agora - emitidoEm > TETO_DA_ESPERA_MS) {
        return resultado("skipped", "turno_nao_terminou");
      }
      return {
        consumer_key: KEY,
        status: "retry",
        retry_at: new Date(agora + ESPERA_ENTRE_TENTATIVAS_MS).toISOString(),
        detail: "turno_em_andamento",
      };
    }

    let passadas = 0;
    const recusas: string[] = [];
    for (const conversa of daIA) {
      try {
        await transferirAgenteDaConversa(pool, {
          organizationId: row.organization_id,
          conversationId: conversa.id,
          agenteDestinoId: agenteId,
          motivo: "regra_de_automacao",
          solicitadoPor: null,
        });
        passadas += 1;
      } catch (err) {
        if (!(err instanceof TransferenciaDeAgenteRecusada)) throw err;
        recusas.push(err.codigo);
      }
    }
    if (passadas === 0) return resultado("skipped", `recusada:${[...new Set(recusas)].join(",")}`);
    return resultado("ok", `conversas_passadas:${passadas}`);
  } catch (err) {
    logger.warn("agente da etapa: não foi possível passar a conversa", {
      organization_id: row.organization_id,
      lead_id: leadId,
      stage_id: etapaId,
      error: err instanceof Error ? err.message.slice(0, 160) : String(err).slice(0, 160),
    });
    // `error` (e não `retry`): o `retry` é o reagendamento benigno e não conta
    // tentativa; falha de banco que não passa tem de chegar ao teto e avisar.
    return resultado("error", "falha_ao_passar_a_conversa");
  }
}

export const agenteDaEtapaHandler: EventHandler = {
  key: KEY,
  naOrgParada: "pula",
  events: ["lead.stage_changed"],
  handle,
};
