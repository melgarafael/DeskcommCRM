/**
 * A FALHA QUE NÃO ESTÁ NO PEDIDO, dita para quem opera.
 *
 * Quando o banco (ou um serviço de fora) falha no meio de uma ferramenta, o
 * texto técnico do erro não diz a quem chamou o que fazer. Quem chamou precisa
 * saber três coisas: que o motivo não está no pedido dele, que vale tentar de
 * novo, e o que informar se repetir. O detalhe técnico serve a quem administra
 * a instalação, e é no log que essa pessoa procura — pelo `request_id`, o mesmo
 * que a auditoria grava na linha da chamada.
 *
 * Uso, nas três formas que as ferramentas têm de avisar:
 *
 *   throw new Error(`listar_pedidos_falhou: ${falhaInterna(ctx, "listar_pedidos_falhou", error)}`);
 *   return { erro: "falha_na_leitura", mensagem: falhaInterna(ctx, "crm_get_ai_agent_turn", error, "en") };
 *   throw new FalhaExplicada(500, "internal_error", undefined, ctx.requestId, falhaInterna(ctx, "…", error));
 *
 * `onde` é a chave de busca no log (o código que a ferramenta já usa, ou o nome
 * dela); não vai na resposta.
 *
 * `jaGravouParte` é para a falha que vem DEPOIS de uma gravação da mesma
 * chamada (a passagem já registrada, um dos assistentes já salvo). Ali
 * "tente de novo" gravaria em dobro: a frase diz que parte já foi gravada e
 * que é para conferir antes de repetir. Com `"nao_se_sabe"`, quem chama não tem
 * como saber se algo foi gravado antes da falha: a frase diz isso e manda
 * conferir antes de repetir.
 *
 * O texto com FORMA DE NOME (`assignee_not_eligible_member`) segue na resposta:
 * é a recusa que uma função nossa do banco escreveu para ser lida, a mesma
 * régua de `lib/mcp/server.ts` para o erro que chega sem ser `Error`.
 *
 * Vigiado por `tests/unit/mcp-falha-da-ferramenta-diz-o-que-fazer.test.ts`.
 */
import { ApiError, FalhaExplicada } from "@/lib/api/types";
import { logger } from "@/lib/logger";

import { PARECE_CODIGO } from "./desfecho-da-chamada";
import type { McpContext, McpToolDefinition } from "./types";

export function falhaInterna(
  ctx: Pick<McpContext, "organizationId" | "requestId">,
  onde: string,
  causa: unknown,
  idioma: "pt" | "en" = "pt",
  jaGravouParte: boolean | "nao_se_sabe" = false,
): string {
  const { message, code } = (typeof causa === "object" && causa !== null ? causa : { message: causa }) as {
    message?: unknown;
    code?: unknown;
  };
  const detalhe = typeof message === "string" ? message : String(message ?? "sem detalhe");
  logger.error("[mcp] a ferramenta não concluiu", {
    onde,
    organization_id: ctx.organizationId,
    request_id: ctx.requestId,
    error: detalhe.slice(0, 500),
    ...(typeof code === "string" ? { code } : {}),
  });
  if (PARECE_CODIGO.test(detalhe)) return detalhe;
  if (jaGravouParte === "nao_se_sabe") {
    return idioma === "en"
      ? `this could not be completed, and the cause is not in your request. From here there is no way to tell ` +
          `whether anything was saved: before repeating, check what was saved, so nothing is saved twice. To ` +
          `investigate, give the request_id ${ctx.requestId} to whoever administers the installation (the detail ` +
          `is in the server log).`
      : `não foi possível concluir, e o motivo não está no seu pedido. Daqui não dá para saber se algo foi ` +
          `gravado: antes de repetir, confira o que ficou gravado, para não gravar em dobro. Para investigar, ` +
          `informe o request_id ${ctx.requestId} a quem administra a instalação (o detalhe fica no log do servidor).`;
  }
  if (jaGravouParte) {
    return idioma === "en"
      ? `this could not be completed, and the cause is not in your request. Part of the operation WAS already saved: ` +
          `before repeating, check what was saved, so nothing is saved twice. To investigate, give the request_id ` +
          `${ctx.requestId} to whoever administers the installation (the detail is in the server log).`
      : `não foi possível concluir, e o motivo não está no seu pedido. Parte da operação JÁ foi gravada: ` +
          `antes de repetir, confira o que ficou gravado, para não gravar em dobro. Para investigar, informe o ` +
          `request_id ${ctx.requestId} a quem administra a instalação (o detalhe fica no log do servidor).`;
  }
  return idioma === "en"
    ? `this could not be completed right now, and the cause is not in your request. Try again in a moment; ` +
        `if it keeps happening, give the request_id ${ctx.requestId} to whoever administers the installation ` +
        `(the detail is in the server log).`
    : `não foi possível concluir agora, e o motivo não está no seu pedido. Tente de novo em instantes; ` +
        `se repetir, informe o request_id ${ctx.requestId} a quem administra a instalação ` +
        `(o detalhe fica no log do servidor).`;
}

/**
 * A mensagem da exceção que o `handler` de uma ferramenta lançou, para os dois
 * pontos que o executam: `lib/mcp/server.ts` e `lib/ai/runtime/tools.ts`.
 *
 * `ApiError` de status 500 ou maior: a mensagem é o retorno de `falhaInterna`,
 * com o nome da ferramenta em `onde`. Para ferramenta de leitura a chamada é a
 * comum, a da frase de tentar de novo. Nas outras categorias, quem executa não
 * tem como saber se o handler gravou algo antes de falhar, e a chamada leva
 * `"nao_se_sabe"`.
 *
 * `FalhaExplicada` e todo outro `Error` saem com a própria mensagem.
 */
export function mensagemDaExcecao(
  ctx: Pick<McpContext, "organizationId" | "requestId">,
  ferramenta: Pick<McpToolDefinition, "name" | "category">,
  err: Error,
): string {
  if (err instanceof ApiError && err.status >= 500 && !(err instanceof FalhaExplicada)) {
    return falhaInterna(ctx, ferramenta.name, err, "pt", ferramenta.category === "read" ? false : "nao_se_sabe");
  }
  return err.message;
}
