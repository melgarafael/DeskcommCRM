/**
 * TESTE DO FIO (#6029): a ligação atende com o agente de voz da COLUNA
 * `voice_calls.ai_agent_id`, não sempre com o primeiro agente ativo da org.
 *
 * O `getActiveVoiceAgent` é dublê; o `getVoiceAgentById` é o de verdade, contra
 * um banco de brinquedo que aplica os `.eq()` — é o que prova que o filtro de
 * organização/canal/ativo é respeitado de ponta a ponta.
 *
 * Casos:
 * (a) `ai_agent_id` preenchido → usa o agente do id (mesma org, canal voice,
 *     ativo), consultando por id + organização, e a sessão Realtime recebe o
 *     prompt e a voz desse agente;
 * (b) `ai_agent_id` nulo → cai no agente ativo, como antes;
 * (c) `ai_agent_id` de outra org → não serve, avisa e cai no ativo;
 * (c2) `ai_agent_id` inativo ou de outro canal → não serve, avisa e cai no ativo;
 * (c3) `ai_agent_id` pausado pela API → não serve, avisa e cai no ativo (#6776);
 * (c4) `ai_agent_id` arquivado → não serve, avisa e cai no ativo (#6776);
 * (d) `ai_agent_id` e ativo nulos → encerra o socket sem abrir sessão.
 *
 * SABOTAGEM: voltar `handleAudioSocketConnection` a chamar só
 * `getActiveVoiceAgent` deixa (a) vermelho; tirar `.eq("organization_id", ...)`
 * de `getVoiceAgentById` deixa (c) vermelho; tirar `.eq("is_active", true)`
 * deixa (c2) vermelho.
 */
import { EventEmitter } from "node:events";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type AgenteFalso = {
  id: string;
  systemPrompt: string;
  voice: string;
  voiceSpeed: number;
  voiceModel: string;
  agendaNaLigacao: boolean;
  ragTopK: number;
  ragSimilarityThreshold: number;
  apiKey: string;
};

type LinhaAgente = {
  id: string;
  organization_id: string;
  channel: string;
  is_active: boolean;
  paused_at: string | null;
  archived_at: string | null;
  system_prompt: string;
  config: Record<string, unknown>;
};

function linhaDeAgente(
  id: string,
  organizationId: string,
  systemPrompt: string,
  voice: string,
  extras: Partial<LinhaAgente> = {},
): LinhaAgente {
  return {
    id,
    organization_id: organizationId,
    channel: "voice",
    is_active: true,
    paused_at: null,
    archived_at: null,
    system_prompt: systemPrompt,
    config: { voice, voice_speed: 1.1, voice_model: "gpt-realtime" },
    ...extras,
  };
}

const AGENTE_ATIVO: AgenteFalso = {
  id: "agente-ativo",
  systemPrompt: "Você é a Ana, agente ativa da organização.",
  voice: "marin",
  voiceSpeed: 1,
  voiceModel: "gpt-realtime",
  agendaNaLigacao: false,
  ragTopK: 5,
  ragSimilarityThreshold: 0.5,
  apiKey: "k",
};

const fakes = vi.hoisted(() => ({
  ultimoWs: null as (EventEmitter & { send: ReturnType<typeof vi.fn>; readyState: number }) | null,
  aiAgentId: null as string | null,
  agentesVoz: [] as LinhaAgente[],
  agenteAtivo: null as AgenteFalso | null,
  filtros: [] as Array<[string, unknown]>,
  chamadasAtivo: [] as string[],
}));

vi.mock("ws", async () => {
  const { EventEmitter: Emissor } = await import("node:events");
  class FakeWs extends Emissor {
    static OPEN = 1;
    readyState = 1;
    send = vi.fn();
    close = vi.fn();
    constructor() {
      super();
      fakes.ultimoWs = this as never;
    }
  }
  return { default: FakeWs };
});

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabela: string) => {
      if (tabela === "ai_agents") {
        const filtros: Array<[string, unknown]> = [];
        const consulta: Record<string, unknown> = {
          select: () => consulta,
          eq: (coluna: string, valor: unknown) => {
            filtros.push([coluna, valor]);
            fakes.filtros.push([coluna, valor]);
            return consulta;
          },
          is: (coluna: string, valor: unknown) => {
            filtros.push([coluna, valor]);
            fakes.filtros.push([coluna, valor]);
            return consulta;
          },
          maybeSingle: async () => {
            const achou = fakes.agentesVoz.find((linha) =>
              filtros.every(([coluna, valor]) => {
                const atual = linha[coluna as keyof LinhaAgente];
                return valor === null ? atual == null : atual === valor;
              }),
            );
            return { data: achou ?? null, error: null };
          },
        };
        return consulta;
      }

      const consultaGenerica: Record<string, unknown> = {
        select: () => consultaGenerica,
        eq: () => consultaGenerica,
        in: () => consultaGenerica,
        not: () => consultaGenerica,
        order: () => consultaGenerica,
        limit: () => consultaGenerica,
        update: () => consultaGenerica,
        single: async () => ({
          data: {
            id: "chamada-1",
            organization_id: "org-1",
            contact_id: "contato-1",
            direction: "outbound",
            status: "ringing",
            ai_agent_id: fakes.aiAgentId,
          },
          error: null,
        }),
        maybeSingle: async () => ({ data: { status: "active" }, error: null }),
        then: (ok: (r: unknown) => unknown) =>
          Promise.resolve({ data: [{ id: "chamada-1" }], error: null }).then(ok),
      };
      return consultaGenerica;
    },
  }),
}));

vi.mock("@/lib/voip/ariClient", () => ({
  connectAriEvents: () => undefined,
  hangupChannel: () => undefined,
  setChannelVariable: () => undefined,
  continueDialplan: () => undefined,
}));

// `getActiveVoiceAgent` é dublê (reserva); `getVoiceAgentById` fica o real.
vi.mock("@/lib/ai/agents", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/ai/agents")>();
  return {
    ...real,
    getActiveVoiceAgent: async (organizationId: string) => {
      fakes.chamadasAtivo.push(organizationId);
      return fakes.agenteAtivo;
    },
  };
});

vi.mock("@/lib/ai/knowledge/busca", () => ({
  buscarConhecimento: async () => ({ trechos: [] }),
  resolverAcervoDoAgente: async () => [],
}));
vi.mock("@/lib/organizacao/operante", () => ({ ehOperante: () => true }));
vi.mock("@/lib/ai/usage/registrar-chamada", () => ({
  registrarChamadaDeIa: async () => undefined,
}));

import { handleAudioSocketConnection } from "./index";

function socketDeBrinquedo() {
  const s = new EventEmitter() as EventEmitter & Record<string, unknown>;
  s.setNoDelay = vi.fn();
  s.write = vi.fn();
  s.end = vi.fn();
  s.destroy = vi.fn();
  s.destroyed = false;
  return s;
}

async function conectar() {
  const socket = socketDeBrinquedo();
  await handleAudioSocketConnection(socket as never, "uuid-1", Buffer.alloc(0));
  return socket;
}

async function abrirSessao() {
  fakes.ultimoWs!.emit("open");
  await vi.waitFor(() =>
    expect(
      fakes.ultimoWs!.send.mock.calls.some(
        (c) => (JSON.parse(c[0] as string) as { type: string }).type === "session.update",
      ),
    ).toBe(true),
  );
  await new Promise((r) => setTimeout(r, 0));
}

function sessao(): { instructions: string; audio: { output: { voice: string; speed: number } } } {
  const bruto = fakes
    .ultimoWs!.send.mock.calls.map(
      (c) => JSON.parse(c[0] as string) as { type: string; session?: unknown },
    )
    .find((e) => e.type === "session.update");
  return (
    bruto as {
      session: { instructions: string; audio: { output: { voice: string; speed: number } } };
    }
  ).session;
}

beforeEach(() => {
  fakes.ultimoWs = null;
  fakes.aiAgentId = null;
  fakes.agentesVoz = [];
  fakes.agenteAtivo = null;
  fakes.filtros = [];
  fakes.chamadasAtivo = [];
  vi.clearAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("fio: agente de voz da ligação por ai_agent_id (#6029)", () => {
  it("(a) ai_agent_id preenchido usa o agente do id e a sessão recebe o prompt e a voz dele", async () => {
    fakes.aiAgentId = "agente-da-ligacao";
    fakes.agentesVoz = [
      linhaDeAgente("agente-da-ligacao", "org-1", "Você é o Bruno, agente da ligação.", "cedar"),
      linhaDeAgente("outro-agente", "org-1", "Você é outro.", "sage"),
    ];
    fakes.agenteAtivo = AGENTE_ATIVO;

    await conectar();
    await abrirSessao();

    expect(fakes.filtros).toEqual(
      expect.arrayContaining([
        ["id", "agente-da-ligacao"],
        ["organization_id", "org-1"],
        ["channel", "voice"],
        ["is_active", true],
        ["paused_at", null],
        ["archived_at", null],
      ]),
    );
    expect(fakes.chamadasAtivo).toEqual([]);
    expect(sessao().instructions).toMatch(/^Você é o Bruno, agente da ligação\./);
    expect(sessao().audio.output).toMatchObject({ voice: "cedar", speed: 1.1 });
  });

  it("(b) ai_agent_id nulo cai no agente ativo da organização, sem consultar por id", async () => {
    fakes.aiAgentId = null;
    fakes.agentesVoz = [
      linhaDeAgente("agente-da-ligacao", "org-1", "Você é o Bruno, agente da ligação.", "cedar"),
    ];
    fakes.agenteAtivo = AGENTE_ATIVO;

    await conectar();
    await abrirSessao();

    expect(fakes.filtros).toEqual([]);
    expect(fakes.chamadasAtivo).toEqual(["org-1"]);
    expect(sessao().instructions).toMatch(/^Você é a Ana, agente ativa da organização\./);
    expect(sessao().audio.output).toMatchObject({ voice: "marin", speed: 1 });
  });

  it("(c) ai_agent_id de outra organização avisa e cai no ativo", async () => {
    fakes.aiAgentId = "agente-de-outra-org";
    fakes.agentesVoz = [
      linhaDeAgente(
        "agente-de-outra-org",
        "org-2",
        "Você é o Carlos, de outra organização.",
        "cedar",
      ),
    ];
    fakes.agenteAtivo = AGENTE_ATIVO;
    const aviso = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await conectar();
    await abrirSessao();

    expect(fakes.filtros).toEqual(
      expect.arrayContaining([
        ["id", "agente-de-outra-org"],
        ["organization_id", "org-1"],
      ]),
    );
    expect(fakes.chamadasAtivo).toEqual(["org-1"]);
    expect(aviso).toHaveBeenCalledWith(expect.stringContaining("agente-de-outra-org"));
    expect(sessao().instructions).toMatch(/^Você é a Ana, agente ativa da organização\./);
    expect(sessao().audio.output).toMatchObject({ voice: "marin", speed: 1 });
  });

  it("(c2) ai_agent_id inativo ou de outro canal avisa e cai no ativo", async () => {
    fakes.aiAgentId = "agente-desligado";
    fakes.agentesVoz = [
      linhaDeAgente("agente-desligado", "org-1", "Você é o inativo.", "cedar", {
        is_active: false,
      }),
      linhaDeAgente("agente-de-texto", "org-1", "Você é o de texto.", "sage", {
        channel: "whatsapp",
      }),
    ];
    fakes.agenteAtivo = AGENTE_ATIVO;
    const aviso = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await conectar();
    await abrirSessao();

    expect(fakes.chamadasAtivo).toEqual(["org-1"]);
    expect(aviso).toHaveBeenCalledWith(expect.stringContaining("agente-desligado"));
    expect(sessao().instructions).toMatch(/^Você é a Ana, agente ativa da organização\./);
    expect(sessao().audio.output).toMatchObject({ voice: "marin", speed: 1 });
  });

  it("(c3) ai_agent_id pausado pela API avisa e cai no ativo (#6776)", async () => {
    fakes.aiAgentId = "agente-pausado";
    fakes.agentesVoz = [
      linhaDeAgente("agente-pausado", "org-1", "Você é o pausado.", "cedar", {
        paused_at: "2026-12-21T13:00:00.000Z",
      }),
      linhaDeAgente("agente-ativo", "org-1", "Você é a outra.", "sage"),
    ];
    fakes.agenteAtivo = AGENTE_ATIVO;
    const aviso = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await conectar();
    await abrirSessao();

    expect(fakes.filtros).toEqual(
      expect.arrayContaining([
        ["id", "agente-pausado"],
        ["organization_id", "org-1"],
        ["channel", "voice"],
        ["is_active", true],
        ["paused_at", null],
        ["archived_at", null],
      ]),
    );
    expect(fakes.chamadasAtivo).toEqual(["org-1"]);
    expect(aviso).toHaveBeenCalledWith(expect.stringContaining("agente-pausado"));
    expect(sessao().instructions).toMatch(/^Você é a Ana, agente ativa da organização\./);
    expect(sessao().audio.output).toMatchObject({ voice: "marin", speed: 1 });
  });

  it("(c4) ai_agent_id arquivado também avisa e cai no ativo", async () => {
    fakes.aiAgentId = "agente-arquivado";
    fakes.agentesVoz = [
      linhaDeAgente("agente-arquivado", "org-1", "Você é o arquivado.", "cedar", {
        archived_at: "2026-12-21T13:00:00.000Z",
      }),
      linhaDeAgente("agente-ativo", "org-1", "Você é a outra.", "sage"),
    ];
    fakes.agenteAtivo = AGENTE_ATIVO;
    const aviso = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await conectar();
    await abrirSessao();

    expect(fakes.chamadasAtivo).toEqual(["org-1"]);
    expect(aviso).toHaveBeenCalledWith(expect.stringContaining("agente-arquivado"));
    expect(sessao().instructions).toMatch(/^Você é a Ana, agente ativa da organização\./);
    expect(sessao().audio.output).toMatchObject({ voice: "marin", speed: 1 });
  });

  it("(d) ai_agent_id sem agente válido e sem ativo encerra o socket, sem abrir sessão", async () => {
    fakes.aiAgentId = "agente-sumido";
    fakes.agentesVoz = [];
    fakes.agenteAtivo = null;
    const erro = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const aviso = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const socket = await conectar();

    expect(fakes.filtros).toEqual(
      expect.arrayContaining([
        ["id", "agente-sumido"],
        ["organization_id", "org-1"],
      ]),
    );
    expect(fakes.chamadasAtivo).toEqual(["org-1"]);
    expect(aviso).toHaveBeenCalled();
    expect(erro).toHaveBeenCalledWith(expect.stringContaining("nenhum agente de voz ativo"));
    expect(socket.end).toHaveBeenCalled();
    expect(fakes.ultimoWs).toBeNull();
  });

  it("(d2) ai_agent_id nulo e sem ativo também encerra o socket", async () => {
    fakes.aiAgentId = null;
    fakes.agenteAtivo = null;
    const erro = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const socket = await conectar();

    expect(fakes.filtros).toEqual([]);
    expect(fakes.chamadasAtivo).toEqual(["org-1"]);
    expect(erro).toHaveBeenCalledWith(expect.stringContaining("nenhum agente de voz ativo"));
    expect(socket.end).toHaveBeenCalled();
    expect(fakes.ultimoWs).toBeNull();
  });
});
