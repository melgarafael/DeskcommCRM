import { DEFAULT_CHANNEL_PROVIDER } from "@/lib/channels";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { tool } from "@/lib/agent-engine/edge/llm/run-model-call";
import {
  applyPreviewPolicy,
  newPreviewResult,
  scenarioContext,
  type TurnPreview,
} from "@/lib/agent-engine/agent/preview";
import type { GateContext } from "@/lib/agent-engine/guardrails/before-send";
import { PACING_DEFAULTS } from "@/lib/agent-engine/pacing/defaults";
import { SPINNING_DEFAULTS } from "@/lib/agent-engine/spinning/defaults";
import { logger } from "@/lib/logger";
import { crmGetOrgMemory } from "@/lib/mcp/tools/evolucao";
import type { McpContext } from "@/lib/mcp/types";

/**
 * #6662 — a memória organizacional é da organização autenticada, não de um
 * contato. No modo Testar sem contato o `crm_get_org_memory` era barrado pela
 * política antes do handler e devolvia `scenario_contact_unavailable`, então o
 * operador não conseguia testar as regras da casa. A liberação é só dessa
 * leitura: contato sem contexto e escritas continuam negados.
 */

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";

const gate = (): GateContext => ({
  now: new Date("2026-09-07T15:00:00Z"),
  body: "Olá, posso ajudar?",
  optedOut: false,
  provider: DEFAULT_CHANNEL_PROVIDER,
  messagingWindow: { lastInboundAt: new Date("2026-09-07T14:00:00Z") },
  pacing: {
    knobs: PACING_DEFAULTS,
    state: { lastSentAt: null, sentToday: 0, numberActivatedAt: null },
    crmDailyLimit: null,
  },
  spinning: { knobs: SPINNING_DEFAULTS, window: [] },
  promise: { table: null },
  semanticPromise: null,
  disclosure: { template: null, isFirstOutbound: false, mode: "inject" },
  lgpd: null,
  casesEnabled: false,
  hasOpenCase: false,
  openedCaseThisTurn: false,
});

const preview = (): TurnPreview =>
  ({
    kind: "sandbox",
    organizationId: ORG_A,
    runId: "preview-run",
    contactId: null,
    channelId: null,
    agent: {},
    context: scenarioContext([]),
    result: newPreviewResult(),
  }) as TurnPreview;

const definition = (executar: (args: unknown) => unknown) =>
  tool({
    inputSchema: z.object({ body: z.string().optional() }),
    execute: async (args) => executar(args),
  });

async function chamar(t: ReturnType<typeof applyPreviewPolicy>, name: string, args: unknown = {}) {
  return t[name]!.execute!(args, { toolCallId: "test", messages: [], context: undefined });
}

function bancoDaMemoria(opcoes: { erro?: string } = {}) {
  const linhas = [
    { id: "a1", organization_id: ORG_A, title: "Regra da casa A", body: "A", source: "human", status: "active" },
    { id: "b1", organization_id: ORG_B, title: "Regra da casa B", body: "B", source: "human", status: "active" },
  ];
  const filtros: Array<[string, string]> = [];

  const supabase = {
    from(tabela: string) {
      const b = {
        select: () => b,
        eq(coluna: string, valor: string) {
          if (tabela === "org_memory_entries") filtros.push([coluna, valor]);
          return b;
        },
        or: () => b,
        order: () => b,
        maybeSingle: async () =>
          tabela === "organizations"
            ? { data: { timezone: "America/Sao_Paulo" }, error: null }
            : { data: null, error: null },
        limit: async () => {
          if (opcoes.erro) return { data: null, error: { message: opcoes.erro } };
          const org = filtros.filter(([coluna]) => coluna === "organization_id").at(-1)?.[1];
          return { data: linhas.filter((linha) => linha.organization_id === org), error: null };
        },
      };
      return b;
    },
  };

  return { supabase, filtros };
}

describe("memória organizacional no simulador sem contato (#6662)", () => {
  it("libera a leitura da memória da organização no modo Testar sem contato", async () => {
    const p = preview();
    const memoria = vi.fn(async () => ({ anotacoes: [{ id: "a1", title: "Regra da casa" }] }));
    const tools = applyPreviewPolicy({ crm_get_org_memory: definition(memoria) }, p, gate(), () => []);

    const r = await chamar(tools, "crm_get_org_memory", { limite: 20 });

    expect(memoria).toHaveBeenCalledOnce();
    expect(r).toEqual({ anotacoes: [{ id: "a1", title: "Regra da casa" }] });
    expect(p.result.impediments).toEqual([]);
  });

  it("continua negando leitura de contato sem contato real no modo Testar", async () => {
    const p = preview();
    const contato = vi.fn(async () => ({ contato: { id: "c1" } }));
    const tools = applyPreviewPolicy({ crm_get_contact: definition(contato) }, p, gate(), () => []);

    const r = (await chamar(tools, "crm_get_contact", { contact_id: "c1" })) as {
      ok: boolean;
      error?: { code?: string };
    };

    expect(contato).not.toHaveBeenCalled();
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe("scenario_contact_unavailable");
  });

  it("continua bloqueando a escrita da memória no modo Testar", async () => {
    const p = preview();
    const gravar = vi.fn(async () => ({ anotacao: { id: "e1" } }));
    const tools = applyPreviewPolicy({ crm_save_org_memory: definition(gravar) }, p, gate(), () => []);
    const args = { titulo: "Regra nova", corpo: "Nunca prometa desconto sem confirmar." };

    const r = await chamar(tools, "crm_save_org_memory", args);

    expect(gravar).not.toHaveBeenCalled();
    expect(r).toMatchObject({ ok: true, status: "proposal_only" });
    expect(p.result.proposals).toContainEqual({ tool: "crm_save_org_memory", arguments: args });
  });

  it("o handler lê somente a memória da organização autenticada", async () => {
    const bancoA = bancoDaMemoria();
    const ctxA = { organizationId: ORG_A, supabase: bancoA.supabase } as unknown as McpContext;

    const respostaA = (await crmGetOrgMemory.handler({ limite: 20 }, ctxA)) as {
      anotacoes: Array<{ id: string }>;
    };

    expect(respostaA.anotacoes.map((a) => a.id)).toEqual(["a1"]);
    expect(bancoA.filtros).toContainEqual(["organization_id", ORG_A]);
    expect(bancoA.filtros).not.toContainEqual(["organization_id", ORG_B]);

    const bancoB = bancoDaMemoria();
    const ctxB = { organizationId: ORG_B, supabase: bancoB.supabase } as unknown as McpContext;

    const respostaB = (await crmGetOrgMemory.handler({ limite: 20 }, ctxB)) as {
      anotacoes: Array<{ id: string }>;
    };

    expect(respostaB.anotacoes.map((a) => a.id)).toEqual(["b1"]);
    expect(bancoB.filtros).toContainEqual(["organization_id", ORG_B]);
  });

  it("a falha na leitura da memória sobe com o código da ferramenta, e o erro do banco fica no log", async () => {
    const banco = bancoDaMemoria({ erro: "conexão recusada" });
    const ctx = { organizationId: ORG_A, requestId: "req-memoria", supabase: banco.supabase } as unknown as McpContext;
    const noLog = vi.spyOn(logger, "error").mockImplementation(() => {});

    const erro = await crmGetOrgMemory.handler({ limite: 20 }, ctx).then(
      () => null,
      (e: Error) => e,
    );
    expect(erro?.message).toMatch(/^ler_memoria_falhou: .*req-memoria/);
    expect(erro?.message).not.toContain("conexão recusada");

    // O erro do banco não se perde: está no log, achável pelo request_id.
    expect(noLog).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        onde: "ler_memoria_falhou",
        organization_id: ORG_A,
        request_id: "req-memoria",
        error: "conexão recusada",
      }),
    );
    noLog.mockRestore();
  });
});
