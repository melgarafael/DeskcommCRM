/**
 * Ponteiro de idempotência dos webhooks LGPD do Nuvemshop (`webhook_events_log`).
 *
 * O Nuvemshop exige 200 em até 3s e reentrega a mesma notificação por até 48h
 * — e os corpos LGPD não trazem `event_id`. Antes da
 * `uniq_webhook_events_log_nuvemshop` (migration 9742) cada reentrega inseria
 * um ponteiro novo e criava um `lgpd_requests` novo para o mesmo titular, além
 * de reemitir `lgpd.redact_received`.
 *
 * O contrato é o da cobrança (`app/api/v1/webhooks/cobranca/[provedor]`):
 *  - linha `processed` → a entrega anterior já virou pedido; o chamador
 *    responde 200 sem refazer nada;
 *  - linha `received`/`error` → a entrega anterior não completou (o emit ou o
 *    insert do pedido falhou); refaz o trabalho NA MESMA linha — reemitir é
 *    inofensivo porque o worker é idempotente por `request_id`;
 *  - `23505` no insert → corrida entre duas entregas simultâneas: o índice
 *    cravou a primeira, a segunda lê a linha existente e segue o mesmo contrato.
 */

import type { createAdminClient } from "@/lib/supabase/admin";

type Admin = ReturnType<typeof createAdminClient>;

/** A linha do ponteiro que já existia no banco. */
export interface PonteiroExistente {
  id: string;
  status: string | null;
}

export type GravacaoDoPonteiro =
  | { tipo: "criado"; id: string }
  | { tipo: "duplicado"; ponteiro: PonteiroExistente }
  | { tipo: "falha_gravacao"; motivo: string };

export interface LinhaDoPonteiro {
  organization_id: string;
  provider: "nuvemshop";
  http_method: "POST";
  headers: Record<string, string>;
  raw_body: string;
  payload_parsed: Record<string, unknown>;
  signature_header: string | null;
  valid_signature: boolean;
  event_type: string;
  external_id: string;
  status: "received";
  attempts: number;
}

/** 23505 = unique_violation — a reentrega cravada pelo índice parcial. */
const ERRO_UNICIDADE = "23505";

/**
 * Grava o ponteiro da entrega. Em duplicata lê a linha existente em vez de
 * inserir de novo — quem decide entre ack e reprocessar é o chamador, pelo
 * `status` que voltou.
 */
export async function gravarPonteiroLgpd(
  admin: Admin,
  linha: LinhaDoPonteiro,
): Promise<GravacaoDoPonteiro> {
  // O `organization_id` fica à vista na própria cadeia: a régua da service role
  // (tests/unit/admin-client-exige-filtro-de-tenant) lê a forma do payload.
  const { organization_id, ...restoDaLinha } = linha;
  const { error, data } = await admin
    .from("webhook_events_log")
    .insert({ organization_id, ...restoDaLinha })
    .select("id")
    .single();

  if (!error && data) {
    return { tipo: "criado", id: data.id as string };
  }

  if ((error as { code?: string } | null)?.code === ERRO_UNICIDADE) {
    const { data: existente, error: leituraErr } = await admin
      .from("webhook_events_log")
      .select("id, status")
      .eq("organization_id", linha.organization_id)
      .eq("provider", linha.provider)
      .eq("event_type", linha.event_type)
      .eq("external_id", linha.external_id)
      .maybeSingle();

    if (leituraErr || !existente) {
      // O índice cravou duplicata, mas a linha sumiu da leitura: seguir sem
      // ponteiro é o comportamento que a rota já tinha para falha de gravação.
      return { tipo: "falha_gravacao", motivo: leituraErr?.message ?? "ponteiro_sumiu" };
    }
    return { tipo: "duplicado", ponteiro: existente };
  }

  return { tipo: "falha_gravacao", motivo: error?.message ?? "insert_sem_dados" };
}

/**
 * Fecha o ponteiro: `processed` quando o pedido LGPD nasceu, `error` com o
 * motivo quando não — a próxima reentrega decide pelo status que encontrar.
 * Falhar aqui é não-bloqueante: linha aberta faz a reentrega reprocessar.
 */
export async function fecharPonteiroLgpd(
  admin: Admin,
  organizationId: string,
  id: string,
  resultado: { ok: true } | { ok: false; motivo: string },
): Promise<void> {
  const agora = new Date().toISOString();
  const valores = resultado.ok
    ? { status: "processed", processed_at: agora, error_message: null }
    : { status: "error", processed_at: agora, error_message: resultado.motivo };

  const { error } = await admin
    .from("webhook_events_log")
    .update(valores)
    .eq("organization_id", organizationId)
    .eq("id", id);
  if (error) {
    console.error(`[lgpd-ponteiro] fechar ponteiro ${id} falhou: ${error.message}`);
  }
}
