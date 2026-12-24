/**
 * A MENSAGEM DE ENCERRAMENTO (#7087) — `settings.mensagem_de_encerramento`.
 *
 * Ao encerrar o atendimento, o cliente recebe uma frase escrita pela empresa:
 * "Seu atendimento foi finalizado."
 *
 * ─── Desligada de fábrica ───────────────────────────────────────────────────
 *
 * Só o `true` explícito liga. Bloco ausente, torto ou sem texto é desligado.
 *
 * ─── Sai ANTES da pesquisa de satisfação ────────────────────────────────────
 *
 * Qualquer mensagem enviada ao cliente depois da pergunta fecha o pedido sem
 * nota (`capturarRespostaDeSatisfacao`). Por isso quem encerra espera este envio
 * terminar e só então pede a nota.
 *
 * ─── Só para quem escreveu nas últimas 24 horas ─────────────────────────────
 *
 * Encerrar em lote passa por aqui. Limpar uma fila antiga não pode mandar
 * mensagem a quem escreveu semanas atrás: para essa pessoa, a frase é um contato
 * inesperado, e para o número é um disparo em massa.
 *
 * ─── Uma vez por atendimento, e nunca lança ─────────────────────────────────
 *
 * O id da mensagem é derivado da conversa e da revisão que foi encerrada: a
 * repetição leva 23505 na chave primária de `messages` e o envio devolve a linha
 * que já existe (`envioAgendadoIdempotente`). Encerrar já aconteceu quando isto
 * roda, e nenhuma falha daqui o desfaz.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { uuidV5 } from "@/lib/automation/actions/call-webhook";
import { adiarAteAJanelaAbrir } from "@/lib/automation/janela-do-canal";
import { logger } from "@/lib/logger";
import { OrgNaoOperanteError } from "@/lib/organizacao/operante";

/** A chave do bloco dentro de `organizations.settings`. */
export const CHAVE_DO_ENCERRAMENTO = "mensagem_de_encerramento";
export const TAMANHO_DO_TEXTO_DE_ENCERRAMENTO = 500;
export const HORAS_DESDE_O_CLIENTE = 24;

/** Namespace fixo dos ids derivados. Trocar este valor faria mensagens repetirem. */
const NAMESPACE_DO_ENCERRAMENTO = "c1f0a2d4-7e3b-4b58-9a86-2d5e8b7f4a13";

export const encerramentoEntradaSchema = z.strictObject({
  ativo: z.boolean(),
  texto: z.string().trim().min(1).max(TAMANHO_DO_TEXTO_DE_ENCERRAMENTO),
});
export type MensagemDeEncerramento = z.infer<typeof encerramentoEntradaSchema>;

/** A opção gravada, ou `null` (ausente ou inválida = desligada). Não lança. */
export function mensagemDeEncerramento(settings: unknown): MensagemDeEncerramento | null {
  const bloco =
    settings !== null && typeof settings === "object" && !Array.isArray(settings)
      ? (settings as Record<string, unknown>)[CHAVE_DO_ENCERRAMENTO]
      : undefined;
  const lido = encerramentoEntradaSchema.safeParse(bloco);
  return lido.success ? lido.data : null;
}

export interface AtendimentoEncerrado {
  /** Da conversa já lida e autorizada por quem encerrou, nunca do corpo do pedido. */
  organizationId: string;
  conversationId: string;
  channelSessionId: string | null;
  /** A revisão que foi encerrada: é ela que separa um atendimento do seguinte. */
  revisao: number;
  requestId: string;
  agora?: Date;
}

/** Envia a mensagem, se couber. Devolve o desfecho nomeado; nunca lança. */
export async function avisarEncerramento(
  admin: SupabaseClient,
  p: AtendimentoEncerrado,
): Promise<{ enviada: boolean; motivo: string }> {
  const desfecho = (enviada: boolean, motivo: string) => {
    if (motivo !== "desligada") {
      logger.info("[mensagem-de-encerramento] desfecho", {
        organization_id: p.organizationId,
        conversation_id: p.conversationId,
        enviada,
        motivo,
      });
    }
    return { enviada, motivo };
  };

  try {
    const { data: org, error: erroDaOrg } = await admin
      .from("organizations")
      .select("settings")
      .eq("id", p.organizationId)
      .maybeSingle();
    if (erroDaOrg) throw new Error(erroDaOrg.message);
    const opcao = mensagemDeEncerramento((org as { settings?: unknown } | null)?.settings);
    if (!opcao?.ativo) return desfecho(false, "desligada");

    const { data, error } = await admin
      .from("conversations")
      .select("is_group, last_inbound_at")
      .eq("organization_id", p.organizationId)
      .eq("id", p.conversationId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    const conversa = data as { is_group: boolean | null; last_inbound_at: string | null } | null;
    if (!conversa) return desfecho(false, "conversa_nao_encontrada");
    if (conversa.is_group) return desfecho(false, "grupo");

    const agora = p.agora ?? new Date();
    const desdeOCliente = agora.getTime() - Date.parse(conversa.last_inbound_at ?? "");
    // `NaN` (o cliente nunca escreveu) também cai aqui: a comparação é falsa.
    if (!(desdeOCliente <= HORAS_DESDE_O_CLIENTE * 60 * 60 * 1000)) {
      return desfecho(false, "cliente_sem_mensagem_recente");
    }
    if (
      p.channelSessionId &&
      (await adiarAteAJanelaAbrir(admin, p.organizationId, p.channelSessionId, agora)) !== null
    ) {
      return desfecho(false, "fora_do_horario_de_envio");
    }

    const { sendMessageHandler } = await import("@/app/api/v1/messages/_handler");
    const mensagem = await sendMessageHandler(
      admin,
      {
        organization_id: p.organizationId,
        actor: { type: "webhook_source", id: "mensagem-de-encerramento" },
        requestId: p.requestId,
        internalMessageId: uuidV5(
          [p.organizationId, p.conversationId, p.revisao].join(":"),
          NAMESPACE_DO_ENCERRAMENTO,
        ),
        envioAgendadoIdempotente: true,
      },
      {
        conversation_id: p.conversationId,
        type: "text",
        body: opcao.texto,
        metadata: { [CHAVE_DO_ENCERRAMENTO]: true },
      },
    );
    // O envio não lança quando o canal recusa: devolve a linha `failed`.
    const status = (mensagem as { status?: string | null } | null)?.status;
    return desfecho(status !== "failed", status === "failed" ? "canal_recusou" : "enviada");
  } catch (erro) {
    if (erro instanceof OrgNaoOperanteError) return desfecho(false, "org_parada");
    logger.warn("[mensagem-de-encerramento] mensagem não enviada", {
      organization_id: p.organizationId,
      conversation_id: p.conversationId,
      detail: erro instanceof Error ? erro.message.slice(0, 160) : "desconhecido",
    });
    return { enviada: false, motivo: "erro" };
  }
}
