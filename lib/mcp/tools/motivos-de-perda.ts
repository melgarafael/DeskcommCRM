/**
 * MCP write tool — crm_update_pipeline_lost_reasons.
 *
 * `crm_move_lead_stage` recusa um motivo de perda fora do vocabulário do funil,
 * e cadastrar um motivo só era possível em Configurações › Funis. Esta é a mesma
 * gravação (`settings.lost_reasons`), com o mesmo papel da tela: administrador.
 *
 * Recebe o que ACRESCENTAR e o que REMOVER, e não a lista inteira: quem manda a
 * lista de volta esquece um motivo ou a categoria dele, e a perda é silenciosa.
 */
import { z } from "zod";

import { ApiError, FalhaExplicada } from "@/lib/api/types";
import { audit } from "@/lib/audit";
import { motivosComCategoriaDoFunil } from "@/lib/leads/motivos-de-perda-do-funil";
import { pipelineConfigPatchSchema } from "@/lib/schemas/settings";

import { falhaInterna } from "../falha-interna";
import type { McpToolDefinition } from "../types";

/** A tela de Funis edita os motivos numa caixa separada por vírgula: um rótulo com vírgula viraria dois no próximo salvar. */
const rotulo = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .refine((v) => !v.includes(","), {
    message: "O motivo não pode ter vírgula: a tela de Funis a usa para separar motivos.",
  });

const inputShape = {
  pipeline_id: z.string().uuid(),
  adicionar: z
    .array(z.object({ label: rotulo, categoria: z.string().trim().min(1).max(40).optional() }))
    .max(50)
    .default([]),
  remover: z.array(z.string().trim().min(1).max(80)).max(50).default([]),
};

type Item = string | { label?: unknown; categoria?: unknown };

const rotuloDe = (item: Item): string | null => {
  const bruto = typeof item === "string" ? item : item?.label;
  return typeof bruto === "string" ? bruto.trim() : null;
};

/** Os motivos como o MCP os mostra — a mesma leitura das telas. */
export function motivosParaOModelo(settings: unknown) {
  return motivosComCategoriaDoFunil(settings).map(({ valor, categoria }) => ({
    label: valor,
    ...(categoria ? { categoria } : {}),
  }));
}

export const crmUpdatePipelineLostReasons: McpToolDefinition<typeof inputShape> = {
  name: "crm_update_pipeline_lost_reasons",
  description:
    "Acrescenta e remove motivos de perda de um funil; os demais ficam como estão. " +
    "Leia antes `motivos_de_perda` em crm_list_pipelines. Para mudar a categoria de um motivo, mande-o em `adicionar` com a nova. " +
    "Remover não altera negócio já perdido. Sem nenhum motivo cadastrado, a tela volta a oferecer os motivos padrão.",
  inputSchema: inputShape,
  category: "write",
  requiresRole: "admin",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const recusa = (
      status: 404 | 409 | 422,
      code: "not_found" | "state_conflict" | "unprocessable_entity",
      mensagem: string,
    ) => new ApiError(status, code, undefined, ctx.requestId, mensagem);
    const falhou = (causa: unknown) =>
      new FalhaExplicada(
        500,
        "internal_error",
        undefined,
        ctx.requestId,
        falhaInterna(ctx, "crm_update_pipeline_lost_reasons", causa),
      );

    const remover = new Set(input.remover);
    if (input.adicionar.length === 0 && remover.size === 0) {
      throw recusa(
        422,
        "unprocessable_entity",
        "Diga o que mudar: motivos em `adicionar` ou em `remover`.",
      );
    }
    if (input.adicionar.some((m) => remover.has(m.label))) {
      throw recusa(
        422,
        "unprocessable_entity",
        "O mesmo motivo está em `adicionar` e em `remover`.",
      );
    }

    const { data: funil, error: erroDeLeitura } = await ctx.supabase
      .from("crm_pipelines")
      .select("settings, updated_at")
      .eq("organization_id", ctx.organizationId)
      .eq("id", input.pipeline_id)
      .maybeSingle();
    if (erroDeLeitura) throw falhou(erroDeLeitura);
    if (!funil) throw recusa(404, "not_found", "Funil não encontrado nesta organização.");

    const settings = (funil.settings ?? {}) as Record<string, unknown>;
    const atuais = (Array.isArray(settings.lost_reasons) ? settings.lost_reasons : []) as Item[];
    const existentes = new Set(atuais.map(rotuloDe));
    const naoEncontrados = [...remover].filter((r) => !existentes.has(r));

    // O item gravado passa intacto: o banco compara o rótulo por igualdade exata.
    const proximos = atuais.filter((item) => !remover.has(rotuloDe(item) ?? ""));
    for (const { label, categoria } of input.adicionar) {
      const i = proximos.findIndex((item) => rotuloDe(item) === label);
      const gravado = proximos[i];
      if (gravado === undefined) proximos.push(categoria ? { label, categoria } : label);
      else if (categoria) {
        proximos[i] = { label: typeof gravado === "string" ? gravado : gravado.label, categoria };
      }
    }

    const resposta = (s: unknown) => ({
      pipeline_id: input.pipeline_id,
      motivos_de_perda: motivosParaOModelo(s),
      nao_encontrados: naoEncontrados,
    });
    if (JSON.stringify(proximos) === JSON.stringify(atuais)) return resposta(settings);

    if (!pipelineConfigPatchSchema.shape.lost_reasons.safeParse(proximos).success) {
      throw recusa(
        422,
        "unprocessable_entity",
        "A lista final não é aceita: são no máximo 50 motivos por funil.",
      );
    }

    // `updated_at` como trava: `settings` guarda a configuração inteira do funil,
    // e gravar por cima de uma edição da tela apagaria o que a pessoa acabou de salvar.
    const proximaConfiguracao = { ...settings, lost_reasons: proximos };
    const { data: gravada, error: erroDeGravacao } = await ctx.supabase
      .from("crm_pipelines")
      .update({ settings: proximaConfiguracao as never })
      .eq("organization_id", ctx.organizationId)
      .eq("id", input.pipeline_id)
      .eq("updated_at", funil.updated_at)
      .select("id")
      .maybeSingle();
    if (erroDeGravacao) throw falhou(erroDeGravacao);
    if (!gravada)
      throw recusa(
        409,
        "state_conflict",
        "O funil foi alterado por outra pessoa agora. Leia de novo e repita.",
      );

    await audit({
      action: "pipeline.config_updated",
      actorUserId: ctx.actor.type === "user" ? ctx.actor.id : null,
      actorApiTokenId: ctx.apiTokenId,
      organizationId: ctx.organizationId,
      resourceType: "pipeline",
      resourceId: input.pipeline_id,
      requestId: ctx.requestId,
      metadata: { via: "mcp", lost_reasons_count: proximos.length },
    });

    return resposta(proximaConfiguracao);
  },
};
