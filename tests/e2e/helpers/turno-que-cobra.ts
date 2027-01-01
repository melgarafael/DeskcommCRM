/**
 * Um turno de resposta DE VERDADE em que o modelo pede uma cobrança (ADR-0009, Entrega 4).
 * Só o modelo é sintético, e só escolhe a ferramenta e a frase: motor, travas, catálogo,
 * gateway e canal são os do produto, contra os dublês HTTP da spec.
 */
import { randomUUID } from "node:crypto";

import pg from "pg";

import { createInboundTurnHandler } from "../../../lib/agent-engine/agent/inbound-turn";
import { seedPlatformPlaybook } from "../../../lib/agent-engine/agent/playbook-seed";
import { previewFixtureRegistry } from "../../../lib/agent-engine/agent/preview-fixture";
import { createFakeRegistry } from "../../../lib/agent-engine/edge/llm/providers";
import { completeJob, enqueueJob, type JobRow } from "../../../lib/agent-engine/queue/queue";
import { db, inserir } from "./cobranca";

const COBRAR = "crm_solicitar_pagamento";

export interface ConversaDoTurno {
  org: string;
  contato: string;
  conversa: string;
  canal: string;
}

/** Devolve o que a ferramenta respondeu ao modelo. `null` = ela nem foi oferecida. */
export async function turnoQueCobra(c: ConversaDoTurno, pergunta: string, pedido: Record<string, unknown>, fala: string): Promise<Record<string, unknown> | null> {
  const pool = new pg.Pool({ connectionString: process.env.SUPABASE_DB_URL, max: 3 });
  const uso = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
  const auxiliar = previewFixtureRegistry().anthropic!("local", "fixture");
  if (typeof auxiliar === "string" || auxiliar.specificationVersion !== "v3") throw new Error("Fixture de modelo incompatível.");
  let resposta: Record<string, unknown> | null = null;
  try {
    await seedPlatformPlaybook(pool);
    const handler = createInboundTurnHandler({
      crmCfg: { supabase: db },
      llmCfg: { anthropicApiKey: "chave-sintetica" },
      embed: async () => ({ embedding: Array(1536).fill(0), promptTokens: 0, model: "fixture" }),
      registry: createFakeRegistry(async (opcoes) => {
        if (!opcoes.tools?.length) return auxiliar.doGenerate(opcoes);
        const resultados = opcoes.prompt.flatMap((m) => (m.role === "tool" ? m.content : [])).filter((p) => p.type === "tool-result");
        const daCobranca = resultados.find((r) => r.toolName === COBRAR);
        if (daCobranca?.output.type === "json") resposta = daCobranca.output.value as Record<string, unknown>;
        const oferecida = opcoes.tools.some((f) => f.name === COBRAR);
        const chamar = (toolName: string, args: Record<string, unknown>) => ({
          content: [{ type: "tool-call" as const, toolCallId: randomUUID(), toolName, input: JSON.stringify(args) }],
          finishReason: { unified: "tool-calls" as const, raw: undefined }, warnings: [], usage: uso,
        });
        if (oferecida && !daCobranca) return chamar(COBRAR, pedido);
        if (!resultados.some((r) => r.toolName === "send_message")) return chamar("send_message", { body: fala });
        return { content: [{ type: "text" as const, text: "Pronto." }], finishReason: { unified: "stop" as const, raw: undefined }, warnings: [], usage: uso };
      }),
      knobs: {
        historyLimit: 30, maxContextTokens: 8000, notesIndexMaxTokens: 500, maxSteps: 5, queuedRetryDelayMs: 1000,
        breaker: { exactFailureWarn: 2, exactFailureBlock: 5, sameToolFailureWarn: 3, sameToolFailureHalt: 8, noProgressWarn: 3, noProgressBlock: 5 },
      },
      log: { info() {}, warn() {}, error() {} },
      sleep: async () => {},
    });

    const agora = new Date().toISOString();
    const mensagem = await inserir("messages", {
      organization_id: c.org, contact_id: c.contato, conversation_id: c.conversa, channel_session_id: c.canal,
      direction: "inbound", type: "text", status: "received", external_id: randomUUID(), body: pergunta, sent_at: agora,
    });
    const marcada = await db.rpc("fn_mark_conversation_message", { p_conv: c.conversa, p_direction: "inbound", p_preview: pergunta, p_at: agora });
    if (marcada.error) throw marcada.error;
    const { job } = await enqueueJob(pool, c.org, {
      kind: "inbound_turn", leadId: c.contato, maxAttempts: 1,
      payload: { conversation_id: c.conversa, contact_id: c.contato, channel_session_id: c.canal, inbound_message_id: mensagem, crm_event_id: randomUUID() },
    });
    // Só o próprio job: a fila do runner é compartilhada.
    const dono = `turno-que-cobra-${job.id}`;
    const { rows } = await pool.query<JobRow>(
      "update job_queue set status='running',locked_by=$3,locked_at=clock_timestamp(),attempts=attempts+1 where organization_id=$1 and id=$2 and status='pending' returning *,locked_at::text claim_acquired_at",
      [c.org, job.id, dono],
    );
    if (rows.length !== 1) throw new Error("A prova não adquiriu o próprio job.");
    await handler(rows[0]!, pool, { workerId: dono });
    await completeJob(pool, job.id, dono, undefined, rows[0]!.claim_acquired_at);
    return resposta;
  } finally {
    await pool.end();
  }
}
