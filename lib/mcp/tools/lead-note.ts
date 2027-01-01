/**
 * MCP write tool — crm_add_lead_note.
 *
 * A linha do tempo do negócio já desenha o tipo `note` ("Anotação"), a partir de
 * `reason`, mas nenhuma ferramenta escrevia uma: o texto livre só cabia no
 * `reason` de `crm_move_lead_stage`, que também muda a etapa, ou na `description`
 * de `crm_update_lead`, que sobrescreve o que havia.
 *
 * A anotação É o efeito, então falha de gravação sobe para quem chamou. Por isso
 * a linha é montada por `buildLeadActivityRow` (a mesma autoria do resto do
 * barramento) e não passa por `emitLeadActivity`, que engole a falha de
 * propósito para não derrubar a operação que descreve.
 */
import { z } from "zod";

import { ApiError, FalhaExplicada } from "@/lib/api/types";
import { audit } from "@/lib/audit";
import { buildLeadActivityRow } from "@/lib/leads/activity-emitter";

import { falhaInterna } from "../falha-interna";
import type { McpToolDefinition } from "../types";
import { recusaSeLeadDePessoal } from "./leads";

const inputShape = {
  lead_id: z.string().uuid(),
  note: z.string().trim().min(1).max(4000).describe("Texto da anotação, como a equipe vai ler."),
};

export const crmAddLeadNote: McpToolDefinition<typeof inputShape> = {
  name: "crm_add_lead_note",
  description:
    "Acrescenta uma anotação de texto livre na linha do tempo de um negócio, para a equipe ler. " +
    "Cada chamada cria uma anotação nova: não apaga as anteriores, não move etapa, não altera campos e não envia mensagem.",
  inputSchema: inputShape,
  category: "write",
  requiresRole: "agent",
  requiresScope: "mcp:write",
  redigirParaAuditoria: (args) => ({
    ...args,
    note: typeof args.note === "string" ? `[redacted:${args.note.length}]` : args.note,
  }),
  handler: async (input, ctx) => {
    const falhou = (causa: unknown) =>
      new FalhaExplicada(
        500,
        "internal_error",
        undefined,
        ctx.requestId,
        falhaInterna(ctx, "crm_add_lead_note", causa),
      );

    const { data: negocio, error: erroDeLeitura } = await ctx.supabase
      .from("crm_leads")
      .select("id, contact_id")
      .eq("organization_id", ctx.organizationId)
      .eq("id", input.lead_id)
      .maybeSingle();
    if (erroDeLeitura) throw falhou(erroDeLeitura);
    if (!negocio) {
      throw new ApiError(
        404,
        "not_found",
        undefined,
        ctx.requestId,
        "Negócio não encontrado nesta organização.",
      );
    }

    const pessoal = await recusaSeLeadDePessoal(ctx, input.lead_id);
    if (pessoal) return pessoal;

    const linha = buildLeadActivityRow({
      organizationId: ctx.organizationId,
      leadId: input.lead_id,
      contactId: (negocio as { contact_id: string | null }).contact_id,
      type: "note",
      sourceModule: "crm",
      actor: ctx.actor,
      reason: input.note,
    });
    const { data: gravada, error: erroDeGravacao } = await ctx.supabase
      .from("crm_lead_activities")
      .insert({ ...linha, organization_id: ctx.organizationId })
      .select("id")
      .single();
    if (erroDeGravacao || !gravada) throw falhou(erroDeGravacao);

    const noteId = (gravada as { id: string }).id;
    await audit({
      action: "lead.note_added",
      actorUserId: ctx.actor.type === "user" ? ctx.actor.id : null,
      actorApiTokenId: ctx.apiTokenId,
      organizationId: ctx.organizationId,
      resourceType: "crm_lead_activity",
      resourceId: noteId,
      requestId: ctx.requestId,
      metadata: {
        via: "mcp",
        actor_type: ctx.actor.type,
        lead_id: input.lead_id,
        chars: input.note.length,
      },
    });

    return { note_id: noteId, lead_id: input.lead_id };
  },
};
