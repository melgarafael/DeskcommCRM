/** Uma porta para o motor de IA existente; nenhuma credencial ou dado do CRM
 * entra no client. cfg vazio proíbe queda para API key da instalação. */
import { recursosDaConversa } from "./recursos-da-conversa";
import { assistenteHabilitado } from "./habilitado";
import { chamadasDoAssistente } from "./pontos";
import type { ModelMessage } from "@/lib/agent-engine/edge/llm/run-model-call";
import { runModelCall } from "@/lib/agent-engine/edge/llm/run-model-call";
import { llmEdgeConfigFromEnv } from "@/lib/agent-engine/edge/llm/credentials";
import { getSkillsPool } from "@/lib/ai/skills/db";

export async function responderComIaDaEmpresa(params: {
  organizationId: string;
  conversa: keyof typeof chamadasDoAssistente;
  system: string;
  messages: ModelMessage[];
  tools?: Parameters<typeof runModelCall>[2]["tools"];
  pararQuando?: Parameters<typeof runModelCall>[2]["pararQuando"];
  maxOutputTokens?: number;
  maxPassos?: number;
}) {
  if (!(await assistenteHabilitado(params.organizationId))) {
    throw new Error("O assistente está desligado nesta empresa.");
  }
  return runModelCall(getSkillsPool(), llmEdgeConfigFromEnv({}), {
    tenantId: params.organizationId,
    ...chamadasDoAssistente[params.conversa],
    system: params.system,
    messages: params.messages,
    ...(params.tools
      ? { tools: params.conversa === "conversa" ? recursosDaConversa(params.tools) : params.tools }
      : {}),
    ...(params.pararQuando ? { pararQuando: params.pararQuando } : {}),
    maxOutputTokens: params.maxOutputTokens ?? 700,
    ...(params.tools
      ? { maxSteps: params.maxPassos ?? (params.conversa === "conversa" ? 3 : 2) }
      : {}),
  });
}
