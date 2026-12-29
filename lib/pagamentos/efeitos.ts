/**
 * O QUE SEGUE DE UMA MUDANÇA na cobrança. Só quem venceu o compare-and-set chega
 * aqui. Nada daqui lança: a mudança já está gravada, e uma linha do tempo que
 * falhou não desfaz um pagamento.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { Actor } from "@/lib/api/handlers/types";
import { audit } from "@/lib/audit";
import type { AuditAction } from "@/lib/audit/actions";
import { emitLeadActivity } from "@/lib/leads/activity-emitter";
import type { ActivityType } from "@/lib/leads/activity-vocabulary";
import { logger } from "@/lib/logger";
import { formatCents } from "@/lib/money";

import { avisoDoEvento } from "./aviso-a-equipe";
import { adaptadorDeRecebimento } from "./adaptadores";
import { avisarSobreCobranca } from "./avisos";
import { CHAVE_DA_COBRANCA, pelaChaveDaEmpresa, type Cobranca } from "./cobranca";
import type { VereditoDoMovimento } from "./confirmar";

/** Os que a equipe precisa saber: viram aviso na Central. */
export const EVENTOS_QUE_AVISAM = ["pagamento.pago", "pagamento.a_conferir", "pagamento.cancelado"] as const;
export type EventoQueAvisa = (typeof EVENTOS_QUE_AVISAM)[number];
/** Todos. Os três últimos alimentam o follow-up e as automações. */
export const EVENTOS_DO_PAGAMENTO = [...EVENTOS_QUE_AVISAM, "pagamento.link_enviado", "pagamento.expirado", "pagamento.estornado"] as const;
export type EventoDoPagamento = (typeof EVENTOS_DO_PAGAMENTO)[number];
export const avisaAEquipe = (tipo: string): tipo is EventoQueAvisa => (EVENTOS_QUE_AVISAM as readonly string[]).includes(tipo);

const ehTeste = (c: Cobranca) => c.conta?.mode === "teste";
export const nomeDoGateway = (c: Pick<Cobranca, "provedor">) => adaptadorDeRecebimento(c.provedor)?.nome ?? c.provedor;

/** O cartão escuta `messages`: tocar a linha é o que o faz reler a cobrança. */
export async function tocarMensagens(admin: SupabaseClient, c: Cobranca): Promise<void> {
  if (!c.conversation_id) return;
  const { error } = await admin
    .from("messages")
    .update({ updated_at: new Date().toISOString() })
    .eq("organization_id", c.organization_id)
    .eq("conversation_id", c.conversation_id)
    .contains("metadata", { [CHAVE_DA_COBRANCA]: c.id });
  if (error) logger.warn("pagamentos.mensagem_nao_tocada", { organization_id: c.organization_id, cobranca_id: c.id, codigo: error.code ?? null });
}

/** `pelaEquipe` = foi uma pessoa, aqui no CRM: o evento sai, e a equipe não é avisada do que ela mesma fez. */
export async function emitirEvento(admin: SupabaseClient, tipo: EventoDoPagamento, c: Cobranca, pelaEquipe = false): Promise<void> {
  const avisar = async () => {
    if (!pelaEquipe && avisaAEquipe(tipo)) await avisarSobreCobranca(admin, c.organization_id, c.id, avisoDoEvento(tipo, c));
  };
  // A entidade do evento é o contato. Contato apagado: ninguém o consumiria, e o dinheiro continua precisando de alguém.
  if (c.contact_id === null) return avisar();
  const { error } = await admin.rpc("emit_event", {
    p_event_type: tipo,
    p_entity_kind: "contact",
    p_entity_id: c.contact_id,
    p_payload: {
      recebimento_id: c.id,
      conversation_id: c.conversation_id,
      lead_id: c.lead_id,
      valor_cents: c.valor_pago_cents ?? c.valor_cents,
      moeda: c.moeda,
      situacao: c.status,
      prova: c.prova,
      ...(pelaEquipe ? { pela_equipe: true } : {}),
      ...(ehTeste(c) ? { teste: true } : {}),
    },
    p_metadata: { origem: "pagamentos" },
    p_organization_id: c.organization_id,
  });
  if (error) {
    logger.error("pagamentos.evento_nao_emitido", { organization_id: c.organization_id, cobranca_id: c.id, tipo, codigo: error.code ?? null });
    await avisar();
  }
}

const FRASE: Partial<Record<ActivityType, (c: Cobranca) => string>> = {
  charge_created: (c) => `Cobrança de ${formatCents(c.valor_cents, c.moeda)} criada ${pelaChaveDaEmpresa(c) ? "com o Pix da empresa" : `no ${nomeDoGateway(c)}`}`,
  payment_confirmed: (c) =>
    c.prova === "baixa_manual"
      ? `Cobrança de ${formatCents(c.valor_cents, c.moeda)} marcada como paga pela equipe`
      : `Pagamento conferido no ${nomeDoGateway(c)} — ${formatCents(c.valor_pago_cents ?? c.valor_cents, c.moeda)}`,
  charge_to_check: (c) =>
    `Recebido ${formatCents(c.valor_pago_cents ?? 0, c.moeda)} de uma cobrança de ${formatCents(c.valor_cents, c.moeda)}: alguém precisa conferir`,
  charge_canceled: (c) => `Cobrança de ${formatCents(c.valor_cents, c.moeda)} ${c.status === "expirada" ? "venceu sem pagamento" : "cancelada"}`,
  charge_refunded: (c) =>
    c.status === "estornada"
      ? `Pagamento de ${formatCents(c.valor_pago_cents ?? c.valor_cents, c.moeda)} devolvido ao cliente`
      : `${formatCents(c.valor_devolvido_cents ?? 0, c.moeda)} devolvidos ao cliente`,
};

/** Sem negócio não há linha do tempo: o histórico fica em Pagamentos de clientes. Nunca leva link, código ou descrição. */
export async function registrarNaLinhaDoTempo(
  admin: SupabaseClient,
  c: Cobranca,
  type: "charge_created" | "payment_confirmed" | "charge_to_check" | "charge_canceled" | "charge_refunded",
  actor: Actor,
  movido?: VereditoDoMovimento,
): Promise<void> {
  if (!c.lead_id) return;
  const sufixo = movido?.moveu ? " · negócio marcado como ganho" : movido?.moveu === false && movido.detalhe ? ` · negócio não movido: ${movido.detalhe}` : "";
  const r = await emitLeadActivity(admin, {
    organizationId: c.organization_id,
    leadId: c.lead_id,
    contactId: c.contact_id,
    type,
    sourceModule: "pagamentos",
    sourceId: c.id,
    actor,
    reason: `${ehTeste(c) ? "[Teste] " : ""}${FRASE[type]!(c)}${sufixo}`,
    payload: {
      recebimento_id: c.id,
      provedor: c.provedor,
      valor_cents: c.valor_cents,
      valor_pago_cents: c.valor_pago_cents,
      moeda: c.moeda,
      ...(ehTeste(c) ? { teste: true } : {}),
      ...(movido ? { movimento: movido } : {}),
    },
  });
  if (!r.ok) logger.warn("pagamentos.atividade_nao_gravada", { organization_id: c.organization_id, cobranca_id: c.id });
}

export async function auditarCobranca(
  action: AuditAction,
  c: Cobranca,
  quem: { userId: string | null; requestId: string },
  extra: Record<string, unknown> = {},
): Promise<void> {
  await audit({
    action,
    actorUserId: quem.userId,
    organizationId: c.organization_id,
    bypassedRls: true,
    resourceType: "pagamento_recebimento",
    resourceId: c.id,
    requestId: quem.requestId,
    metadata: {
      ...(quem.userId === null ? { actor_type: "system" } : {}),
      conversation_id: c.conversation_id,
      lead_id: c.lead_id,
      provedor: c.provedor,
      valor_cents: c.valor_cents,
      valor_pago_cents: c.valor_pago_cents,
      ...(c.valor_devolvido_cents === null ? {} : { valor_devolvido_cents: c.valor_devolvido_cents }),
      moeda: c.moeda,
      situacao: c.status,
      motivo: c.conferir_motivo,
      ...(ehTeste(c) ? { teste: true } : {}),
      ...extra,
    },
  });
}
