/** Uma porta para o motor de IA existente; nenhuma credencial ou dado do CRM
 * entra no client. cfg vazio proíbe queda para API key da instalação. */
import type { ModelMessage } from "@/lib/agent-engine/edge/llm/run-model-call";
import { runModelCall } from "@/lib/agent-engine/edge/llm/run-model-call";
import { llmEdgeConfigFromEnv } from "@/lib/agent-engine/edge/llm/credentials";
import { getSkillsPool } from "@/lib/ai/skills/db";

export async function responderComIaDaEmpresa(params: {
  organizationId: string;
  purpose: "gerencial_chat" | "gerencial_followup" | "gerencial_automacao";
  system: string;
  messages: ModelMessage[];
  tools?: Parameters<typeof runModelCall>[2]["tools"];
  maxOutputTokens?: number;
  escolha: { provider: string; model: string };
}) {
  return runModelCall(getSkillsPool(), llmEdgeConfigFromEnv({}), {
    tenantId: params.organizationId,
    purpose: params.purpose,
    llmOverride: { provider: params.escolha.provider },
    selecaoExplicitaDoUsuario: true,
    model: params.escolha.model,
    system: params.system,
    messages: params.messages,
    ...(params.tools ? { tools: params.tools } : {}),
    maxOutputTokens: params.maxOutputTokens ?? 700,
    ...(params.tools ? { maxSteps: params.purpose === "gerencial_chat" ? 3 : 2 } : {}),
  });
}
