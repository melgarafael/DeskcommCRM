/**
 * Gatilho de COBRANÇA ENVIADA (`trigger_config.kind='payment_link_sent'`, ADR-0009
 * §11.3). O par é uma peça só, como em `gatilho-caso.ts`: a cobrança entregue ao
 * cliente abre; paga, a conferir, cancelada, vencida ou devolvida fecha.
 *
 * Duas diferenças para o molde:
 *  - a inscrição guarda DE QUAL COBRANÇA nasceu (`recebimento_id`): o pago de uma
 *    não encerra o fluxo aberto por outra;
 *  - o fechamento alcança a inscrição `dormente`, que o molde não alcança: quem
 *    pagou não pode ser acordado para ser cobrado.
 *
 * O evento é pista: antes de abrir, a cobrança é relida. Fora de ordem ou atrasado,
 * um "enviada" de cobrança já paga não abre nada.
 */
import { contatoRecusouOFluxo } from "@/lib/opt-out/recusa-no-fluxo";
import type { SupabaseClient } from "@supabase/supabase-js";

import { serviceForEvent } from "@/lib/atendimento/origem";
import type { EventRow } from "@/lib/event-log/dispatcher";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { lerCobranca } from "@/lib/pagamentos/cobranca";
import { EVENTO_DA_SITUACAO } from "@/lib/pagamentos/vocabulario";

import { canalDaConversaSupabase, createSupabaseFollowupGateDb, decidirAgenteDoEnrollmentAutomatico, noDeGatilhoDoGrafo } from "./agent-followup-gate";
import { triggerConfigSchema } from "./api-schemas";
import { flowGraphSchema } from "./graph-schema";

export const EVENTO_COBRANCA_ENVIADA = "pagamento.link_enviado";
export const EVENTOS_QUE_FECHAM = ["pagamento.pago", "pagamento.a_conferir", "pagamento.cancelado", "pagamento.expirado", "pagamento.estornado"] as const;
/** Como `gatilho-caso.ts`: evento represado não inscreve ninguém de surpresa. */
export const IDADE_MAXIMA_MS = 60 * 60 * 1000;
/** `dormente` entra: é a espera longa, e é onde está quem ainda não pagou. */
const VIVOS = ["active", "waiting_reply", "paused_handoff", "paused_manual", "dormente"];

const uuid = (v: unknown): string | null => (typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v) ? v : null);

/** O que aconteceu, em uma palavra por desfecho: vai para o `detail` do evento, que é onde se descobre por que não nasceu. */
export async function aplicaGatilhoDePagamento(admin: SupabaseClient, row: EventRow, agora = Date.now()): Promise<{ efeito: number; detalhe: string }> {
  const recebimentoId = uuid(row.payload?.recebimento_id);
  if (!recebimentoId) return { efeito: 0, detalhe: "sem_cobranca" };
  return row.event_type === EVENTO_COBRANCA_ENVIADA ? abrir(admin, row, recebimentoId, agora) : fechar(admin, row, recebimentoId);
}

/** Sem teto de idade: cancelar tarde é parar de incomodar alguém. */
async function fechar(admin: SupabaseClient, row: EventRow, recebimentoId: string): Promise<{ efeito: number; detalhe: string }> {
  const pagou = row.event_type === "pagamento.pago";
  const { data, error } = await admin
    .from("followup_enrollments")
    .update({
      status: "cancelled",
      outcome: pagou ? "converted" : null,
      cancel_reason: row.event_type.replace(".", "_"),
      next_eval_at: null,
      claimed_until: null,
      completed_at: new Date().toISOString(),
    })
    .eq("organization_id", row.organization_id)
    .eq("recebimento_id", recebimentoId)
    .in("status", VIVOS)
    .select("id, current_node_id");
  if (error) throw new Error(error.message);
  const encerradas = (data ?? []) as Array<{ id: string; current_node_id: string | null }>;
  for (const e of encerradas) {
    await registrar(admin, row, e.id, e.current_node_id, "cancelled_by_payment", `gatilho-pagamento-fecha:${row.id}:${e.id}`, { recebimento_id: recebimentoId, motivo: row.event_type });
  }
  return { efeito: encerradas.length, detalhe: `encerradas=${encerradas.length}` };
}

async function abrir(admin: SupabaseClient, row: EventRow, recebimentoId: string, agora: number): Promise<{ efeito: number; detalhe: string }> {
  const org = row.organization_id;
  if (row.created_at && agora - Date.parse(row.created_at) > IDADE_MAXIMA_MS) return { efeito: 0, detalhe: "evento_velho" };
  if (!(await moduloLigado(admin, "link_de_pagamento", org))) return { efeito: 0, detalhe: "modulo_desligado" };
  const fluxos = await fluxosArmados(admin, org);
  if (fluxos.length === 0) return { efeito: 0, detalhe: "nenhum_fluxo" };
  const c = await lerCobranca(admin, org, recebimentoId);
  if (!c || c.status !== "pendente") return { efeito: 0, detalhe: "cobranca_encerrada" };
  // Pix da empresa e modo manual: ninguém avisa que pagou, e o fluxo cobraria quem já pagou.
  if (c.gateway_id === null) return { efeito: 0, detalhe: "sem_conferencia" };
  if (c.contact_id === null) return { efeito: 0, detalhe: "sem_contato" };

  const fronteira = await serviceForEvent(admin, org, row.id, c.contact_id);
  if (!fronteira) return { efeito: 0, detalhe: "atendimento_encerrado" };
  const canal = await canalDaConversaSupabase(admin, org, fronteira.conversation_id);
  const contagem = { inscritas: 0, ja_em_fluxo: 0, sem_agente: 0, recusou_ofertas: 0 };
  for (const fluxo of fluxos) {
    const no = await noInicial(admin, org, fluxo.active_version_id);
    if (!no) continue;
    const { agentId, barrado } = await decidirAgenteDoEnrollmentAutomatico(createSupabaseFollowupGateDb(admin), org, fluxo.id, no.pedeAgente, canal);
    if (barrado) {
      contagem.sem_agente++;
      continue;
    }
    // #6433: quem recusou ofertas não entra em fluxo de Marketing.
    if (await contatoRecusouOFluxo(admin, { organization_id: org, pointer_id: fluxo.id, contact_id: c.contact_id })) {
      contagem.recusou_ofertas++;
      continue;
    }
    // Sem `next_eval_at`: o relógio do banco decide (migration 0147).
    const { data, error } = await admin
      .from("followup_enrollments")
      .insert({
        organization_id: org,
        pointer_id: fluxo.id,
        version_id: fluxo.active_version_id,
        contact_id: c.contact_id,
        conversation_id: fronteira.conversation_id,
        service_boundary: fronteira,
        current_node_id: no.id,
        agent_id: agentId,
        recebimento_id: recebimentoId,
      })
      .select("id")
      .maybeSingle();
    if (error) {
      // 23505 = o contato já está num fluxo. Um por vez é regra do motor.
      if (error.code !== "23505") throw new Error(error.message);
      contagem.ja_em_fluxo++;
      continue;
    }
    contagem.inscritas++;
    const id = (data as { id: string } | null)?.id;
    if (id) await registrar(admin, row, id, no.id, "enrolled_by_payment_sent", `gatilho-pagamento:${row.id}`, { recebimento_id: recebimentoId });
  }
  // Pagou enquanto a inscrição nascia: o evento do pagamento pode ter passado antes dela.
  if (contagem.inscritas > 0) {
    const agoraEsta = (await lerCobranca(admin, org, recebimentoId))?.status;
    const fim = agoraEsta && EVENTO_DA_SITUACAO[agoraEsta];
    if (fim) await fechar(admin, { ...row, event_type: fim }, recebimentoId);
  }
  return { efeito: contagem.inscritas, detalhe: Object.entries(contagem).map(([k, v]) => `${k}=${v}`).join(" ") };
}

async function fluxosArmados(admin: SupabaseClient, org: string): Promise<Array<{ id: string; active_version_id: string }>> {
  const { data, error } = await admin
    .from("followup_flow_pointers")
    .select("id, active_version_id, trigger_config, surface")
    .eq("organization_id", org)
    .eq("status", "active")
    .not("active_version_id", "is", null);
  if (error) throw new Error(error.message);
  return ((data ?? []) as Array<{ id: string; active_version_id: string; trigger_config: unknown; surface?: string | null }>).filter((f) => {
    const lido = triggerConfigSchema.safeParse(f.trigger_config);
    return f.surface !== "atendimento" && lido.success && lido.data.kind === "payment_link_sent";
  });
}

async function noInicial(admin: SupabaseClient, org: string, versionId: string) {
  const { data, error } = await admin.from("followup_flow_versions").select("graph").eq("organization_id", org).eq("id", versionId).maybeSingle();
  if (error) throw new Error(error.message);
  return data ? noDeGatilhoDoGrafo(flowGraphSchema.parse(data.graph)) : null;
}

async function registrar(admin: SupabaseClient, row: EventRow, enrollmentId: string, nodeId: string | null, tipo: string, chave: string, payload: Record<string, unknown>): Promise<void> {
  const { error } = await admin.from("followup_enrollment_events").insert({
    organization_id: row.organization_id,
    enrollment_id: enrollmentId,
    node_id: nodeId,
    event_type: tipo,
    payload: { ...payload, event_log_id: row.id },
    idempotency_key: chave,
  });
  if (error && error.code !== "23505") throw new Error(error.message);
}
