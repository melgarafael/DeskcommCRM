/**
 * ESCREVER a autorização de IA de um contato — num lugar só.
 *
 * As quatro origens elegíveis (webhook do Respondi, match de campanha na
 * ingestão, ação de automação `send_ai_message`, retomada manual pela tela)
 * chamam `autorizarContatoParaIA`. A `reason` é o rastro: quem lê
 * `contacts.ai_authorized_reason` sabe por que a IA pôde assumir.
 *
 * `revogarAutorizacaoDeIA` é o oposto — usado quando um humano assume o
 * atendimento (a retomada para a IA re-autoriza; a passagem para humano revoga).
 * `force_human` continua sendo a trava dura e irrevogável pelo agente; isto aqui
 * é a camada de elegibilidade, não a de handoff.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";
import { RECUSA_DO_ATENDIMENTO_AUTOMATIZADO, recusouAtendimentoAutomatizado } from "@/lib/lgpd/recusa-registrada";

export type MotivoDeAutorizacao =
  | `respondi:${string}`
  | `campanha:${string}`
  | `automacao:${string}`
  | "retomada_manual";

/**
 * Carimba `contacts.ai_authorized_at = now()` + `ai_authorized_reason`.
 * Best-effort: falha vira log, nunca derruba o fluxo que chamou (webhook,
 * ingestão, automação). Um contato que não ficou autorizado por erro de banco
 * simplesmente segue com atendimento humano — o lado seguro.
 *
 * `apenasSeNaoAutorizado`: quando `true`, não re-carimba um contato que já tem
 * `ai_authorized_at` (evita que match de campanha em toda mensagem fique
 * reescrevendo a origem de um lead que veio do Respondi).
 *
 * Quem recusou o atendimento automatizado (`consent.automated_service`) não é
 * autorizado por origem nenhuma: a função consulta a régua da devolução ao
 * agente (`recusouAtendimentoAutomatizado`) e devolve `autorizou: false`.
 */
export async function autorizarContatoParaIA(
  supabase: SupabaseClient,
  input: {
    organizationId: string;
    contactId: string;
    reason: MotivoDeAutorizacao;
    apenasSeNaoAutorizado?: boolean;
  },
): Promise<{ ok: boolean; autorizou: boolean }> {
  try {
    // A recusa do atendimento automatizado: lida antes, pela régua única. Leitura
    // que falha não autoriza — o mesmo lado seguro do erro de gravação abaixo.
    const { data: atual, error: erroDeLeitura } = await supabase
      .from("contacts")
      .select("consent")
      .eq("organization_id", input.organizationId)
      .eq("id", input.contactId)
      .maybeSingle();
    if (erroDeLeitura) {
      logger.warn("[elegibilidade] autorização de IA não gravada", {
        organization_id: input.organizationId,
        contact_id: input.contactId,
        reason: input.reason,
        detail: erroDeLeitura.message.slice(0, 160),
      });
      return { ok: false, autorizou: false };
    }
    if (recusouAtendimentoAutomatizado((atual as { consent?: unknown } | null)?.consent)) {
      logger.info("[elegibilidade] autorização de IA não concedida", {
        organization_id: input.organizationId,
        contact_id: input.contactId,
        reason: input.reason,
        motivo: RECUSA_DO_ATENDIMENTO_AUTOMATIZADO,
      });
      return { ok: true, autorizou: false };
    }

    // A marca PERMANENTE "sempre atendimento humano" (issue 2379) vale AQUI
    // também: re-autorizar é meio do caminho de assumir a conversa, e nenhuma
    // origem (respondi, campanha, automação, retomada) pode reabrir o que um
    // humano trancou. O `.eq` no filtro — e não uma leitura antes — é o que
    // torna a recusa atômica: 0 linhas casadas, e `autorizou` volta false.
    let q = supabase
      .from("contacts")
      .update({
        ai_authorized_at: new Date().toISOString(),
        ai_authorized_reason: input.reason,
      })
      .eq("organization_id", input.organizationId)
      .eq("id", input.contactId)
      .eq("ai_opt_out", false);

    if (input.apenasSeNaoAutorizado) {
      q = q.is("ai_authorized_at", null);
    }

    const { data, error } = await q.select("id").maybeSingle();
    if (data == null && !error) {
      // Nenhuma linha casou: ou o contato não existe nesta org, ou a marca
      // permanente barrou. Os dois são "não autorizado" — o lado seguro — e o
      // log distingue para quem investiga por que a IA continuou muda.
      logger.info("[elegibilidade] autorização de IA não concedida", {
        organization_id: input.organizationId,
        contact_id: input.contactId,
        reason: input.reason,
      });
    }
    if (error) {
      logger.warn("[elegibilidade] autorização de IA não gravada", {
        organization_id: input.organizationId,
        contact_id: input.contactId,
        reason: input.reason,
        detail: error.message.slice(0, 160),
      });
      return { ok: false, autorizou: false };
    }
    return { ok: true, autorizou: data != null };
  } catch (err) {
    logger.warn("[elegibilidade] autorização de IA falhou", {
      organization_id: input.organizationId,
      contact_id: input.contactId,
      reason: input.reason,
      detail: err instanceof Error ? err.message.slice(0, 160) : "desconhecido",
    });
    return { ok: false, autorizou: false };
  }
}

/**
 * Limpa a autorização — a IA volta a NÃO responder (no gate 'allowlist') até
 * alguém re-autorizar. Best-effort pela mesma razão.
 */
export async function revogarAutorizacaoDeIA(
  supabase: SupabaseClient,
  input: { organizationId: string; contactId: string },
): Promise<void> {
  try {
    const { error } = await supabase
      .from("contacts")
      .update({ ai_authorized_at: null, ai_authorized_reason: null })
      .eq("organization_id", input.organizationId)
      .eq("id", input.contactId);
    if (error) {
      logger.warn("[elegibilidade] revogação de autorização de IA não gravada", {
        organization_id: input.organizationId,
        contact_id: input.contactId,
        detail: error.message.slice(0, 160),
      });
    }
  } catch (err) {
    logger.warn("[elegibilidade] revogação de autorização de IA falhou", {
      organization_id: input.organizationId,
      contact_id: input.contactId,
      detail: err instanceof Error ? err.message.slice(0, 160) : "desconhecido",
    });
  }
}
