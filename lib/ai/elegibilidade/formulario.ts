import type { SupabaseClient } from "@supabase/supabase-js";
import { logger } from "@/lib/logger";
import { ttlDaAutorizacaoMs } from "@/lib/ai/elegibilidade/gate";

/** Reservados: preserva os tipos do envio, sem converter privacidade em consentimento. */
export function camposDeAutorizacaoDoFormulario(payload: Record<string, unknown>) {
  return {
    ai_service_consent:
      typeof payload.ai_service_consent === "boolean" ? payload.ai_service_consent : null,
    submission_status: payload.submission_status === "completed" ? "completed" : "incomplete",
    ai_service_consent_version:
      typeof payload.ai_service_consent_version === "string" &&
      payload.ai_service_consent_version.length <= 120
        ? payload.ai_service_consent_version
        : "",
    // A hora do aceite que o formulário assina no corpo. Só o reconsentimento a usa (doc 539): a assinatura
    // cobre o corpo e não a chegada, então é ela que ordena o aceite contra a recusa.
    ...(typeof payload.ai_service_consent_at === "string" && payload.ai_service_consent_at.length <= 40
      ? { ai_service_consent_at: payload.ai_service_consent_at }
      : {}),
  };
}

/**
 * Os campos de autorização entram PRIMEIRO: `limitarCampos` guarda só os 60
 * iniciais, e um formulário grande cortaria o consentimento — ou a recusa,
 * que é o lado aberto da falha (a revogação não aconteceria).
 */
export function camposDaCaptacao(
  camposDoFormulario: Record<string, unknown>,
  payload: Record<string, unknown>,
  autorizaIA: boolean,
): Record<string, unknown> {
  return { ...(autorizaIA ? camposDeAutorizacaoDoFormulario(payload) : {}), ...camposDoFormulario };
}

/**
 * A decisão e a escrita são atômicas no banco; falha deixa a captação para humano.
 * A validade vai do servidor para o banco: a renovação de uma autorização vencida
 * usa a MESMA régua do gate (`AI_ALLOWLIST_TTL_DAYS`).
 */
export async function autorizarCaptacaoParaIA(
  admin: SupabaseClient,
  input: {
    organizationId: string;
    sourceId: string;
    leadId: string;
    contactId: string;
    requestId: string;
  },
): Promise<boolean> {
  try {
    const { data, error } = await admin.rpc("fn_authorize_ai_form_capture", {
      p_organization_id: input.organizationId,
      p_source_id: input.sourceId,
      p_lead_id: input.leadId,
      p_contact_id: input.contactId,
      p_request_id: input.requestId,
      // `bigint` no banco: dia fracionário daria ms não inteiro, a RPC falharia
      // inteira e a RECUSA deixaria de revogar.
      p_ttl_ms: Math.round(ttlDaAutorizacaoMs(process.env)),
    });
    if (error) throw error;
    return data === true;
  } catch {
    logger.warn("[elegibilidade] autorização por formulário não gravada", {
      organization_id: input.organizationId,
      source_id: input.sourceId,
      request_id: input.requestId,
    });
    return false;
  }
}

/**
 * SÓ O TITULAR DESFAZ A RECUSA DO ATENDIMENTO AUTOMATIZADO (doc de decisão 539, opção A).
 *
 * O gesto é um envio NOVO do formulário em que ele aceita o atendimento automatizado; quem confere o envio e
 * retira a recusa, num ato só, é o banco (`fn_reconsentir_atendimento_automatizado`). A trava de atendimento humano
 * fica: a conversa volta ao agente pela devolução de sempre, que deixa de encontrar a recusa.
 *
 * Falha devolve `false`: a recusa permanece, que é o lado seguro.
 */
export async function reconsentirPorFormulario(
  admin: SupabaseClient,
  input: {
    organizationId: string;
    sourceId: string;
    leadId: string;
    contactId: string;
    requestId: string;
    /** A rota casou o contato pelo telefone que ele JÁ tinha (não pelo e-mail, nem por um telefone gravado agora). */
    casouPeloTelefone: boolean;
  },
): Promise<boolean> {
  if (!input.casouPeloTelefone) return false;
  try {
    const { data, error } = await admin.rpc("fn_reconsentir_atendimento_automatizado", {
      p_organization_id: input.organizationId,
      p_source_id: input.sourceId,
      p_lead_id: input.leadId,
      p_contact_id: input.contactId,
      p_request_id: input.requestId,
      p_casou_pelo_telefone: input.casouPeloTelefone,
    });
    if (error) throw error;
    return data === true;
  } catch {
    logger.warn("[elegibilidade] reconsentimento por formulário não gravado", {
      organization_id: input.organizationId,
      source_id: input.sourceId,
      request_id: input.requestId,
    });
    return false;
  }
}
