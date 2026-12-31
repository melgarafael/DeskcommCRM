/**
 * `crm_solicitar_pagamento` — o agente de atendimento pede uma cobrança (ADR-0009,
 * desenho §11.1). Só existe dentro do turno que responde ao cliente: contato,
 * conversa e quem entrega a mensagem vêm do motor, nunca dos argumentos. O modelo
 * aponta o quê; valor, link e código são do servidor.
 */
import { z } from "zod";

import { solicitarPagamento, type OQueCobrar } from "@/lib/pagamentos/pedido-da-ia";
import { VALOR_MAXIMO_CENTS } from "@/lib/pagamentos/vocabulario";

import type { McpToolDefinition } from "../types";

const inputShape = {
  o_que: z
    .enum(["itens", "proposta_aceita", "valor_combinado"])
    .describe("itens = produtos do catálogo; proposta_aceita = o total da proposta que o cliente aceitou; valor_combinado = um valor acertado na conversa, que a equipe confirma."),
  itens: z
    .array(z.object({ codigo: z.string().trim().min(1).max(120), quantidade: z.number().int().min(1).max(999) }))
    .min(1)
    .max(20)
    .optional()
    .describe("Só com o_que=itens: o código que crm_search_products devolve e a quantidade."),
  valor_cents: z.number().int().positive().max(VALOR_MAXIMO_CENTS).optional().describe("Só com o_que=valor_combinado: o valor em centavos."),
  descricao: z.string().trim().min(1).max(200).optional().describe("Só com o_que=valor_combinado: o que está sendo pago. O cliente lê esta frase."),
  documento: z.string().trim().max(20).optional().describe("CPF ou CNPJ de quem paga. Só peça ao cliente se a ferramenta disser que falta."),
};

const recusa = (motivo: string, mensagem: string) => ({ permitido: false as const, motivo, mensagem });

export const crmSolicitarPagamento: McpToolDefinition<typeof inputShape> = {
  name: "crm_solicitar_pagamento",
  description:
    "Cobra o cliente desta conversa. Use só quando ele quiser pagar. O sistema decide o valor pelo cadastro e envia sozinho o link e o código Pix: nunca escreva link, código ou chave. Também serve para reenviar uma cobrança aberta. Se ele disser que já pagou, não confirme nem cobre de novo. Siga a mensagem que ela devolve.",
  inputSchema: inputShape,
  category: "write",
  requiresRole: "agent",
  requiresScope: "mcp:write",
  // O CPF vai ao gateway e não fica na auditoria.
  redigirParaAuditoria: (args) => ({ ...args, ...(args.documento === undefined ? {} : { documento: "[redigido]" }) }),
  handler: async (input, ctx) => {
    if (!ctx.entregarCobranca || !ctx.contatoDoTurno || !ctx.conversaDoTurno || ctx.actor.type !== "ai_agent" || !ctx.actor.agent_id) {
      return recusa("fora_do_atendimento", "Só dá para cobrar durante o atendimento do cliente nesta conversa.");
    }
    let oque: OQueCobrar;
    if (input.o_que === "itens") {
      if (!input.itens) return recusa("faltam_itens", "Informe em itens o código e a quantidade de cada produto.");
      oque = { tipo: "itens", itens: input.itens };
    } else if (input.o_que === "valor_combinado") {
      if (!input.valor_cents || !input.descricao) return recusa("faltam_dados", "Informe valor_cents e descricao do que foi combinado.");
      oque = { tipo: "valor_combinado", valorCents: input.valor_cents, descricao: input.descricao };
    } else {
      oque = { tipo: "proposta_aceita" };
    }
    return solicitarPagamento(ctx.supabase, {
      organizationId: ctx.organizationId,
      conversationId: ctx.conversaDoTurno,
      contactId: ctx.contatoDoTurno,
      agentId: ctx.actor.agent_id,
      ator: ctx.actor,
      requestId: ctx.requestId,
      oque,
      documento: input.documento?.replace(/\D/g, "") || null,
      entregar: ctx.entregarCobranca,
    });
  },
};
