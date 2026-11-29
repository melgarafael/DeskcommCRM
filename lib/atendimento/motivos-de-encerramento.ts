/**
 * MOTIVOS DE ENCERRAMENTO DA CONVERSA (migration 9591, modelo do Umbler Talk).
 *
 * Duas tabelas, duas perguntas:
 *
 *   | pergunta                             | onde mora                     |
 *   |--------------------------------------|-------------------------------|
 *   | quais motivos a organização oferece? | `conversation_close_reasons`  |
 *   | por que ESTE atendimento foi fechado?| `conversation_close_records`  |
 *
 * O registro é por EPISÓDIO (`service_revision`), não por conversa: a conversa
 * reaberta sobe a revisão e o motivo antigo deixa de ser o atual sozinho.
 *
 * A REGRA DE OBRIGATORIEDADE é a do Umbler: com pelo menos um motivo ATIVO,
 * quem encerra pela tela escolhe um. Sem motivo ativo, encerrar é como sempre
 * foi — é por isso que nada muda para quem não cadastrar nenhum. Token de API,
 * automação e encerramento em lote não são cobrados: não há pessoa diante de
 * um diálogo para escolher.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { ApiError } from "@/lib/api/types";
import { logger } from "@/lib/logger";

export const NOME_DO_MOTIVO_MAX = 60;

export const motivoCreateSchema = z.object({
  name: z.string().trim().min(1).max(NOME_DO_MOTIVO_MAX),
  sort_order: z.number().int().min(0).max(10_000).optional(),
});

export const motivoPatchSchema = z
  .object({
    name: z.string().trim().min(1).max(NOME_DO_MOTIVO_MAX),
    is_active: z.boolean(),
    sort_order: z.number().int().min(0).max(10_000),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, {
    message: "Informe ao menos um campo (name, is_active ou sort_order).",
  });

export interface MotivoDeEncerramento {
  id: string;
  name: string;
  is_active: boolean;
  sort_order: number;
}

export const COLUNAS_DO_MOTIVO = "id, name, is_active, sort_order, created_at, updated_at";

/**
 * O motivo informado vale para ESTA organização? E ele é obrigatório?
 *
 * Devolve o id a gravar (ou `null` quando não há motivo e ele não é cobrado).
 * Lança 422 quando falta motivo obrigatório ou quando o id não é um motivo
 * ATIVO da organização — nunca grava id de outra organização.
 */
export async function resolverMotivoDoEncerramento(
  admin: Pick<SupabaseClient, "from">,
  p: {
    organizationId: string;
    reasonId: string | null | undefined;
    /** Pessoa encerrando pela tela: só ela é cobrada. */
    cobrarObrigatorio: boolean;
    requestId: string;
  },
): Promise<string | null> {
  // Nada a conferir: token/automação sem motivo não paga a leitura.
  if (!p.reasonId && !p.cobrarObrigatorio) return null;
  const { data, error } = await admin
    .from("conversation_close_reasons")
    .select("id")
    .eq("organization_id", p.organizationId)
    .eq("is_active", true);
  if (error) throw new ApiError(500, "internal_error", undefined, p.requestId, error.message);
  const ativos = new Set(((data ?? []) as Array<{ id: string }>).map((r) => r.id));

  if (p.reasonId) {
    if (!ativos.has(p.reasonId)) {
      throw new ApiError(
        422,
        "close_reason_invalid",
        undefined,
        p.requestId,
        "Motivo de encerramento inválido ou desativado.",
      );
    }
    return p.reasonId;
  }
  if (p.cobrarObrigatorio && ativos.size > 0) {
    throw new ApiError(
      422,
      "close_reason_required",
      undefined,
      p.requestId,
      "Escolha o motivo do encerramento.",
    );
  }
  return null;
}

/**
 * Grava o motivo do episódio que acabou de fechar. Idempotente pela PK
 * (organização, conversa, revisão): o replay do mesmo encerramento não duplica.
 *
 * A falha aqui NÃO desfaz o encerramento — a conversa já fechou, e responder
 * erro faria a pessoa fechar de novo. Fica no log, como a auditoria.
 */
export async function registrarMotivoDoEncerramento(
  admin: Pick<SupabaseClient, "from">,
  p: {
    organizationId: string;
    conversationId: string;
    serviceRevision: number;
    reasonId: string;
    closedByUserId: string | null;
  },
): Promise<void> {
  const { error } = await admin.from("conversation_close_records").upsert(
    {
      organization_id: p.organizationId,
      conversation_id: p.conversationId,
      service_revision: p.serviceRevision,
      reason_id: p.reasonId,
      closed_by_user_id: p.closedByUserId,
    },
    { onConflict: "organization_id,conversation_id,service_revision", ignoreDuplicates: true },
  );
  if (error) {
    logger.error("[encerramento] motivo de encerramento não gravado", {
      err: error.message,
      conversationId: p.conversationId,
    });
  }
}
