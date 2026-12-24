/**
 * EXCLUSÃO DE TAREFA POR MCP (#4516) — a ferramenta que a main não tem.
 *
 * A main tem `lib/mcp/tools/tarefas.ts` (#4838) com `crm_list_tasks`,
 * `crm_create_task` e `crm_update_task` — esta última já conclui e reabre pelo
 * `status`. Faltava apagar, e só isso mora aqui, chamando o MESMO `_handler` das
 * rotas: a leitura do estado anterior, o audit e a organização vêm de
 * `app/api/v1/tasks/_handler.ts`, não de uma segunda regra.
 *
 * O escopo é o `mcp:write` de toda escrita por MCP (doc 376, 1A). O papel segue
 * o `DELETE /api/v1/tasks/[id]`: token externo precisa de `manager`; o agente da
 * casa (sem `tokenScopes`, ver `lib/mcp/escopo-do-token.ts`) segue com o piso do
 * `requiresRole`.
 */
import { z } from "zod";

import { excluirTarefaHandler } from "@/app/api/v1/tasks/_handler";
import { ApiError } from "@/lib/api/types";
import { ensureRole } from "@/lib/mcp/auth";
import { falhaInterna } from "@/lib/mcp/falha-interna";
import type { McpContext, McpToolDefinition } from "@/lib/mcp/types";

/** O ensinamento por código de recusa — o mesmo tom das tools de agenda. */
const ENSINO_POR_CODIGO: Record<string, string> = {
  not_found: "não achei essa tarefa nesta organização. Confira o id com `crm_list_tasks`.",
  validation_failed:
    "os dados não fecharam (responsável fora da equipe, demanda encerrada ou vínculo inexistente). Confira antes de repetir.",
  state_conflict: "a demanda vinculada já foi encerrada. Crie a tarefa numa demanda em andamento.",
  idempotency_conflict:
    "essa chave de idempotência já foi usada com outro conteúdo. Use uma chave nova para uma tarefa nova.",
  idempotency_in_progress:
    "a mesma requisição ainda está em curso. Espere alguns instantes e repita com a MESMA chave.",
};

/**
 * Recusa de negócio vira RESPOSTA, não exceção: o cliente precisa do `motivo`
 * para decidir (repetir? pedir correção?), e uma string de erro crua perde o
 * código. Infra quebra continua subindo — não é limite de negócio.
 *
 * `ApiError` de status 500 ou maior: a mensagem dele vai ao log por
 * `falhaInterna`, com o nome da ferramenta em `onde`, e a resposta soma ao
 * ensino do código o `request_id`.
 */
async function comRecusa<T>(
  ctx: McpContext,
  ferramenta: string,
  chave: string,
  fn: () => Promise<T>,
): Promise<T | { [k: string]: unknown; motivo: string; mensagem: string }> {
  try {
    return await fn();
  } catch (e) {
    if (!(e instanceof ApiError)) throw e;
    let mensagem = ENSINO_POR_CODIGO[e.code] ?? "não consegui completar agora.";
    if (e.status >= 500) {
      falhaInterna(ctx, ferramenta, e);
      mensagem += ` Se repetir, informe o request_id ${ctx.requestId} a quem administra a instalação (o detalhe fica no log do servidor).`;
    }
    return { [chave]: false, motivo: e.code, mensagem };
  }
}

/** O contexto que o handler compartilha com a rota — mesma forma, mesmas regras. */
function ctxDoHandler(ctx: McpContext): Parameters<typeof excluirTarefaHandler>[1] {
  return {
    organization_id: ctx.organizationId,
    actor: ctx.actor,
    requestId: ctx.requestId,
    ...(ctx.apiTokenId ? { apiTokenId: ctx.apiTokenId } : {}),
  };
}

const exclusaoShape = {
  task_id: z.string().uuid(),
};

export const crmDeleteTask: McpToolDefinition<typeof exclusaoShape> = {
  name: "crm_delete_task",
  description:
    "APAGA uma tarefa de vez. Não há como desfazer. " +
    "Se a intenção é só encerrar o trabalho, use `crm_update_task` com `status: \"done\"` — apagar tira o registro de que a tarefa existiu. " +
    "Tarefa de outra organização não é encontrada.",
  inputSchema: exclusaoShape,
  category: "write",
  requiresRole: "ai_operator",
  requiresScope: "mcp:write",
  handler: async (input, ctx) =>
    comRecusa(ctx, "crm_delete_task", "deleted", async () => {
      // O mesmo papel que o `DELETE /api/v1/tasks/[id]` cobra do token.
      if (ctx.tokenScopes !== undefined) ensureRole(ctx.role, "manager");
      const r = await excluirTarefaHandler(ctx.supabase, ctxDoHandler(ctx), { id: input.task_id });
      return { deleted: r.deleted };
    }),
};
