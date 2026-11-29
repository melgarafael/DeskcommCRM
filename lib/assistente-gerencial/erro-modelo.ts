/** Classificação segura de falhas. Não inclui mensagens cruas, prompts nem tokens em logs. */
import { logger } from "@/lib/logger";
import { falhaDoAssistente } from "./falha";
import {
  LlmBudgetExceededError,
  LlmModelNotEnabledError,
  LlmProviderUnknownError,
} from "@/lib/agent-engine/edge/llm/run-model-call";
import { LlmNotConfiguredError } from "@/lib/agent-engine/edge/llm/credentials";
import { ParProvedorModeloInvalidoError } from "@/lib/ai/par-provedor-modelo";

export function tratarErroDoModelo(
  erro: unknown,
  ctx: { requestId: string; provider: string; model: string; idioma?: string },
): Response {
  const fail = falhaDoAssistente(ctx.idioma);
  const status = (erro as { statusCode?: unknown } | null)?.statusCode;
  const statusHttp = typeof status === "number" ? status : undefined;
  const codigo = (erro as { code?: unknown } | null)?.code;
  const sqlstate = typeof codigo === "string" && /^[0-9A-Z]{5}$/.test(codigo) ? codigo : undefined;
  logger.error("[assistente-gerencial] falha ao consultar IA", {
    ...ctx,
    tipo: erro instanceof Error ? erro.name : "desconhecido",
    statusHttp,
    sqlstate,
  });
  if (erro instanceof LlmBudgetExceededError)
    return fail("ai_budget_exceeded", "O orçamento de IA da empresa bloqueou esta chamada.", 409, {
      requestId: ctx.requestId,
    });
  if (erro instanceof LlmNotConfiguredError)
    return fail(
      "ai_not_configured",
      "A credencial da empresa não está pronta para esta chamada.",
      409,
      { requestId: ctx.requestId },
    );
  if (
    erro instanceof LlmModelNotEnabledError ||
    erro instanceof LlmProviderUnknownError ||
    erro instanceof ParProvedorModeloInvalidoError
  )
    return fail(
      "ai_invalid_model",
      "O provedor ou modelo não está disponível para sua empresa.",
      422,
      { requestId: ctx.requestId },
    );
  if (statusHttp === 401 || statusHttp === 403)
    return fail(
      "ai_provider_denied",
      "A IA recusou a autenticação; verifique a conexão da assinatura ou API.",
      502,
      { requestId: ctx.requestId },
    );
  if (statusHttp === 429)
    return fail("ai_provider_limited", "Limite de uso da conta de IA atingido.", 503, {
      requestId: ctx.requestId,
    });
  if (statusHttp === 404)
    return fail("ai_model_unavailable", "O provedor não encontrou o modelo solicitado.", 422, {
      requestId: ctx.requestId,
    });
  return fail(
    "ai_unavailable",
    "Não foi possível concluir a chamada. Consulte os logs do servidor com esta referência.",
    503,
    { requestId: ctx.requestId },
  );
}
