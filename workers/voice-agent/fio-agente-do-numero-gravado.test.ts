/**
 * TESTE DO FIO (#6777): a chamada de entrada grava em `voice_calls.ai_agent_id`
 * o "Agente de voz" escolhido no número da Telefonia
 * (`routing.default_ai_agent_id`), e não deixa a coluna sem valor.
 *
 * Prova o insert de `handleStasisStart` (workers/voice-agent/index.ts) com
 * dublês de Supabase, ARI e contato:
 * - número com agente → insert da entrada leva `ai_agent_id` igual ao
 *   `default_ai_agent_id` devolvido pelo roteamento;
 * - número sem agente → insert da entrada leva `ai_agent_id: null` (a queda
 *   para o agente ativo é decidida depois, em `handleAudioSocketConnection`).
 *
 * SABOTAGEM DO FIO: remover `ai_agent_id: routing.default_ai_agent_id` do
 * insert da entrada (workers/voice-agent/index.ts) deixa o primeiro caso
 * vermelho.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const fakes = vi.hoisted(() => ({
  inseridas: [] as Array<Record<string, unknown>>,
  roteamento: {
    organization_id: "org-6777",
    routing_mode: "ai",
    default_ai_agent_id: null as string | null,
    fallback_user_id: null as string | null,
  },
  hangup: vi.fn<(...a: Array<unknown>) => unknown>(),
  setVar: vi.fn<(...a: Array<unknown>) => unknown>(),
  continuar: vi.fn<(...a: Array<unknown>) => unknown>(),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (_tabela: string) => ({
      insert: (linha: Record<string, unknown>) => {
        fakes.inseridas.push(linha);
        const resultado = { data: { id: "chamada-6777" }, error: null };
        return {
          select: () => ({ single: async () => resultado }),
          then: (ok: (r: unknown) => unknown) => Promise.resolve(resultado).then(ok),
        };
      },
    }),
    rpc: () => ({ single: async () => ({ data: fakes.roteamento, error: null }) }),
  }),
}));

vi.mock("@/lib/voip/ariClient", () => ({
  connectAriEvents: () => undefined,
  hangupChannel: (...args: Array<unknown>) => fakes.hangup(...args),
  setChannelVariable: (...args: Array<unknown>) => fakes.setVar(...args),
  continueDialplan: (...args: Array<unknown>) => fakes.continuar(...args),
}));

vi.mock("@/lib/voip/resolve-caller", () => ({
  resolveOrCreateCallerContact: async () => null,
}));

vi.mock("@/lib/leads/nascimento-do-lead", () => ({
  garantirLeadDaConversa: async () => ({ criado: false, motivo: "sem_contato" }),
}));

vi.mock("@/lib/ai/agents", () => ({
  getActiveVoiceAgent: async () => null,
  getVoiceAgentById: async () => null,
}));

vi.mock("@/lib/ai/knowledge/busca", () => ({
  buscarConhecimento: async () => ({ trechos: [] }),
  resolverAcervoDoAgente: async () => [],
}));

vi.mock("@/lib/organizacao/operante", () => ({ ehOperante: () => true }));

import { handleStasisStart } from "./index";

function eventoDeEntrada() {
  return {
    type: "StasisStart",
    channel: {
      id: "canal-6777",
      dialplan: { exten: "5511999990000" },
      caller: { number: "+553****0000" },
    },
  };
}

beforeEach(() => {
  fakes.inseridas = [];
  fakes.roteamento = {
    organization_id: "org-6777",
    routing_mode: "ai",
    default_ai_agent_id: "agente-do-numero",
    fallback_user_id: null,
  };
  vi.clearAllMocks();
});

describe("fio: agente de voz do número gravado no insert da entrada (#6777)", () => {
  it("número com agente escolhido grava ai_agent_id igual ao default_ai_agent_id do roteamento", async () => {
    await handleStasisStart(eventoDeEntrada() as never);

    expect(fakes.inseridas).toHaveLength(1);
    const linha = fakes.inseridas[0]!;
    expect(Object.prototype.hasOwnProperty.call(linha, "ai_agent_id")).toBe(true);
    expect(linha).toMatchObject({
      organization_id: "org-6777",
      direction: "inbound",
      status: "ringing",
      ai_agent_id: "agente-do-numero",
    });
    expect(fakes.continuar).toHaveBeenCalledTimes(1);
  });

  it("número sem agente escolhido grava ai_agent_id nulo", async () => {
    fakes.roteamento.default_ai_agent_id = null;

    await handleStasisStart(eventoDeEntrada() as never);

    expect(fakes.inseridas).toHaveLength(1);
    const linha = fakes.inseridas[0]!;
    expect(Object.prototype.hasOwnProperty.call(linha, "ai_agent_id")).toBe(true);
    expect(linha.ai_agent_id).toBeNull();
    expect(fakes.continuar).toHaveBeenCalledTimes(1);
  });
});
