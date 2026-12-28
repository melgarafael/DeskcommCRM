/**
 * FIO: o prazo da fase de banco ao atender (#6799) nunca deixa a linha de
 * `voice_calls` como `connected` sem ponte aberta.
 *
 * O `connected` (o claim) é a única escrita da fase. Se o prazo vence antes
 * dele, ele não pode sair; se vence com ele já a caminho do banco, ele é
 * desfeito para `ended` / `timeout`. Uma linha `connected` sem ponte não seria
 * fechada por ninguém: o ChannelDestroyed só casa `ringing`, e o
 * recover-stuck-calls não toca em `connected`.
 *
 * O teste vigia a PROPRIEDADE por ponto de espera, não cada guarda: as guardas
 * antes do claim cobrem umas às outras (apagar só uma não muda o resultado,
 * porque a seguinte pega).
 *
 * O dublê guarda a linha e aplica os MESMOS filtros que o código manda
 * (`eq`/`in`), e conta os INSERTs em `event_log`: o aviso de ligação perdida é
 * um INSERT sem chave única, então "exatamente um" é medido, não suposto.
 *
 * SABOTAGENS (medidas na execução do #6801, todas vermelhas):
 * - tirar a guarda do prazo logo antes do claim = "idioma da organização" fica
 *   vermelho (o claim sai depois do encerramento);
 * - tirar o desfazer depois do claim = "o claim responde depois do prazo" e
 *   "ChannelDestroyed depois de o claim aplicar" ficam vermelhos;
 * - publicar o aviso sem conferir que o desfazer casou a linha = "o desfazer
 *   que não casa a linha não publica" fica vermelho;
 * - gravar `handled_by: null` no desfazer = "ligação FEITA daqui" fica
 *   vermelho (a saída já nasce com `handled_by = ai`).
 */
import { EventEmitter } from "node:events";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Linha = Record<string, unknown>;
type PontoDeEspera = "status" | "agentePorId" | "agenteAtivo" | "locale" | "claim";

const fakes = vi.hoisted(() => ({
  linha: {} as Record<string, unknown>,
  eventos: [] as Array<Record<string, unknown>>,
  pedidosDeClaim: 0,
  espera: {} as Record<string, number>,
  /** Quando o banco APLICA o claim, em ms depois do pedido (a resposta vem em `espera.claim`). */
  claimAplicaEm: 0,
  wsAbertos: 0,
  agente: {
    id: "agente-1",
    systemPrompt: "p",
    voice: "marin",
    voiceSpeed: 1,
    voiceModel: "gpt-realtime",
    agendaNaLigacao: false,
    ragTopK: 5,
    ragSimilarityThreshold: 0.5,
    apiKey: "k",
  },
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
      fakes.wsAbertos += 1;
    }
  }
  return { default: FakeWs };
});

vi.mock("@/lib/supabase/admin", () => {
  const depois = <T,>(ms: number, fazer: () => T) =>
    new Promise<T>((ok) => setTimeout(() => ok(fazer()), ms));

  return {
    createAdminClient: () => ({
      from: (tabela: string) => {
        if (tabela === "event_log") {
          return {
            insert: async (linha: Linha) => {
              fakes.eventos.push(linha);
              return { data: null, error: null };
            },
          };
        }

        if (tabela === "organizations") {
          let colunas = "";
          const leitura = {
            select: (c: string) => {
              colunas = c;
              return leitura;
            },
            eq: () => leitura,
            maybeSingle: () =>
              colunas === "locale"
                ? depois(fakes.espera.locale ?? 0, () => ({ data: { locale: "pt-BR" }, error: null }))
                : depois(fakes.espera.status ?? 0, () => ({ data: { status: "active" }, error: null })),
          };
          return leitura;
        }

        // voice_calls: leitura da linha, claim, desfazer e ChannelDestroyed.
        let mudanca: Linha | null = null;
        const filtros: Array<(l: Linha) => boolean> = [];
        const aplicar = () => {
          const casou = filtros.every((f) => f(fakes.linha));
          if (casou && mudanca) Object.assign(fakes.linha, mudanca);
          return casou;
        };
        const consulta = {
          select: () => consulta,
          single: async () => ({ data: { ...fakes.linha }, error: null }),
          update: (valores: Linha) => {
            mudanca = valores;
            return consulta;
          },
          eq: (col: string, valor: unknown) => {
            filtros.push((l) => l[col] === valor);
            return consulta;
          },
          in: (col: string, valores: unknown[]) => {
            filtros.push((l) => valores.includes(l[col]));
            return consulta;
          },
          // O ChannelDestroyed termina em `.maybeSingle()`.
          maybeSingle: async () => {
            const casou = aplicar();
            return { data: casou ? { ...fakes.linha } : null, error: null };
          },
          // O claim e o desfazer são aguardados direto depois do `.select("id")`.
          then: (ok: (r: unknown) => unknown, falha?: (e: unknown) => unknown) => {
            if (mudanca?.status !== "connected") {
              const casou = aplicar();
              return Promise.resolve({ data: casou ? [{ id: fakes.linha.id }] : [], error: null }).then(ok, falha);
            }
            fakes.pedidosDeClaim += 1;
            const aplicado = depois(fakes.claimAplicaEm, aplicar);
            return depois(fakes.espera.claim ?? 0, () => undefined)
              .then(() => aplicado)
              .then((casou) => ({ data: casou ? [{ id: fakes.linha.id }] : [], error: null }))
              .then(ok, falha);
          },
        };
        return consulta;
      },
    }),
  };
});
vi.mock("@/lib/voip/ariClient", () => ({
  connectAriEvents: () => undefined,
  hangupChannel: () => undefined,
  setChannelVariable: () => undefined,
  continueDialplan: () => undefined,
}));
vi.mock("@/lib/ai/agents", () => ({
  getVoiceAgentById: () => new Promise((ok) => setTimeout(() => ok(fakes.agente), fakes.espera.agentePorId ?? 0)),
  getActiveVoiceAgent: () => new Promise((ok) => setTimeout(() => ok(fakes.agente), fakes.espera.agenteAtivo ?? 0)),
}));
vi.mock("@/lib/ai/knowledge/busca", () => ({
  buscarConhecimento: async () => ({ trechos: [] }),
  resolverAcervoDoAgente: async () => [],
}));
vi.mock("@/lib/organizacao/operante", () => ({ ehOperante: () => true }));
vi.mock("@/lib/ai/usage/registrar-chamada", () => ({ registrarChamadaDeIa: async () => undefined }));

import { handleAudioSocketConnection, handleChannelDestroyed, PRAZO_DA_LEITURA_NO_BANCO_MS } from "./index";

const CANAL = "canal-1";
const DEPOIS_DO_PRAZO = PRAZO_DA_LEITURA_NO_BANCO_MS + 1_000;

function socketDeBrinquedo() {
  return Object.assign(new EventEmitter(), {
    write: vi.fn(),
    end: vi.fn(),
    setNoDelay: vi.fn(), // a ponte chama no construtor; sem isto ela lança e o controle mede a exceção
    destroyed: false,
    writableEnded: false,
  });
}

/** Atende, deixa o prazo vencer e espera tudo que estava a caminho do banco responder. */
async function atenderAteDepoisDoPrazo(socket: ReturnType<typeof socketDeBrinquedo>) {
  const atendimento = handleAudioSocketConnection(socket as never, CANAL, Buffer.alloc(0));
  await vi.advanceTimersByTimeAsync(PRAZO_DA_LEITURA_NO_BANCO_MS);
  await atendimento;
  expect(socket.end).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(DEPOIS_DO_PRAZO);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  fakes.linha = {
    id: "chamada-1",
    organization_id: "org-1",
    status: "ringing",
    direction: "inbound",
    contact_id: "contato-1",
    peer_phone: "27999990000",
    ai_agent_id: null,
    asterisk_channel_id: CANAL,
    answered_at: null,
    handled_by: null,
    end_reason: null,
  };
  fakes.eventos = [];
  fakes.pedidosDeClaim = 0;
  fakes.espera = { status: 10, agentePorId: 10, agenteAtivo: 10, locale: 10, claim: 10 };
  fakes.claimAplicaEm = 0;
  fakes.wsAbertos = 0;
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("fio: o prazo do banco ao atender não deixa a linha connected sem ponte", () => {
  it("controle: banco rápido abre a ponte, a linha fica connected e nada é publicado", async () => {
    const socket = socketDeBrinquedo();
    const atendimento = handleAudioSocketConnection(socket as never, CANAL, Buffer.alloc(0));
    await vi.advanceTimersByTimeAsync(100);
    await atendimento;
    expect(fakes.wsAbertos).toBe(1);
    expect(socket.end).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(DEPOIS_DO_PRAZO);
    expect(console.warn).not.toHaveBeenCalledWith(expect.stringContaining("prazo do banco ao atender"));
    expect(fakes.linha.status).toBe("connected");
    expect(fakes.eventos).toHaveLength(0);
  });

  it.each<[string, PontoDeEspera, string | null]>([
    ["status da organização", "status", null],
    ["agente da ligação (ai_agent_id)", "agentePorId", "agente-1"],
    ["agente ativo da organização", "agenteAtivo", null],
    ["idioma da organização", "locale", null],
  ])("%s responde depois do prazo: o claim não sai e a linha segue tocando", async (_, ponto, aiAgentId) => {
    fakes.linha.ai_agent_id = aiAgentId;
    fakes.espera[ponto] = DEPOIS_DO_PRAZO;
    const socket = socketDeBrinquedo();

    await atenderAteDepoisDoPrazo(socket);

    expect(fakes.pedidosDeClaim).toBe(0);
    expect(fakes.linha.status).toBe("ringing"); // quem fecha é o ChannelDestroyed
    expect(fakes.wsAbertos).toBe(0);
  });

  it("o claim responde depois do prazo: a linha é desfeita para ended/timeout e a recebida vira UM aviso", async () => {
    fakes.espera.claim = DEPOIS_DO_PRAZO;
    const socket = socketDeBrinquedo();

    await atenderAteDepoisDoPrazo(socket);

    expect(fakes.pedidosDeClaim).toBe(1);
    expect(fakes.linha).toMatchObject({ status: "ended", end_reason: "timeout", answered_at: null, handled_by: null });
    expect(fakes.wsAbertos).toBe(0);
    expect(fakes.eventos).toHaveLength(1);
    expect(fakes.eventos[0]).toMatchObject({
      event_type: "voice_call.missed",
      payload: { call_id: "chamada-1", contact_id: "contato-1", end_reason: "timeout" },
    });
  });

  it("ligação FEITA daqui com o claim depois do prazo: volta a `ended`/`timeout` com o `handled_by` de antes, sem aviso", async () => {
    Object.assign(fakes.linha, { direction: "outbound", handled_by: "ai" });
    fakes.espera.claim = DEPOIS_DO_PRAZO;
    const socket = socketDeBrinquedo();

    await atenderAteDepoisDoPrazo(socket);

    expect(fakes.pedidosDeClaim).toBe(1);
    expect(fakes.linha).toMatchObject({ status: "ended", end_reason: "timeout", answered_at: null, handled_by: "ai" });
    expect(fakes.eventos).toHaveLength(0); // só a recebida é "perdida"
  });
});

describe("fio: o desfazer e o ChannelDestroyed, nas duas ordens, publicam exatamente um aviso", () => {
  async function comChannelDestroyedEm(ms: number, socket: ReturnType<typeof socketDeBrinquedo>) {
    const atendimento = handleAudioSocketConnection(socket as never, CANAL, Buffer.alloc(0));
    await vi.advanceTimersByTimeAsync(ms);
    await handleChannelDestroyed({ type: "ChannelDestroyed", channel: { id: CANAL } } as never);
    await vi.advanceTimersByTimeAsync(PRAZO_DA_LEITURA_NO_BANCO_MS);
    await atendimento;
    await vi.advanceTimersByTimeAsync(DEPOIS_DO_PRAZO);
  }

  it("ChannelDestroyed antes de o claim aplicar: ele fecha a linha e o claim não casa", async () => {
    fakes.espera.claim = DEPOIS_DO_PRAZO;
    fakes.claimAplicaEm = PRAZO_DA_LEITURA_NO_BANCO_MS + 500;
    const socket = socketDeBrinquedo();

    await comChannelDestroyedEm(PRAZO_DA_LEITURA_NO_BANCO_MS + 200, socket);

    expect(fakes.pedidosDeClaim).toBe(1);
    expect(fakes.linha).toMatchObject({ status: "ended", end_reason: "timeout" });
    expect(fakes.wsAbertos).toBe(0);
    expect(fakes.eventos).toHaveLength(1);
  });

  it("ChannelDestroyed depois de o claim aplicar: ele não casa, e o desfazer fecha e publica", async () => {
    fakes.espera.claim = DEPOIS_DO_PRAZO;
    fakes.claimAplicaEm = 0;
    const socket = socketDeBrinquedo();

    await comChannelDestroyedEm(PRAZO_DA_LEITURA_NO_BANCO_MS + 200, socket);

    expect(fakes.linha).toMatchObject({ status: "ended", end_reason: "timeout", answered_at: null });
    expect(fakes.wsAbertos).toBe(0);
    expect(fakes.eventos).toHaveLength(1);
  });

  it("o desfazer que não casa a linha não publica: outro caminho já a tinha fechado", async () => {
    fakes.espera.claim = DEPOIS_DO_PRAZO;
    fakes.claimAplicaEm = 0;
    setTimeout(() => Object.assign(fakes.linha, { status: "ended", end_reason: "user_ended" }), PRAZO_DA_LEITURA_NO_BANCO_MS + 500);
    const socket = socketDeBrinquedo();

    await atenderAteDepoisDoPrazo(socket);

    expect(fakes.linha).toMatchObject({ status: "ended", end_reason: "user_ended" });
    expect(fakes.eventos).toHaveLength(0);
  });
});


describe("wire: the caller hangs up while the database is preparing the call", () => {
  function disconnect(socket: ReturnType<typeof socketDeBrinquedo>) {
    socket.destroyed = true;
    socket.emit("close");
  }

  it("does not claim the call or open a voice session after disconnecting before the claim", async () => {
    fakes.espera.locale = 1_000;
    const socket = socketDeBrinquedo();
    const atendimento = handleAudioSocketConnection(socket as never, CANAL, Buffer.alloc(0));
    await vi.advanceTimersByTimeAsync(100);
    disconnect(socket);
    await vi.advanceTimersByTimeAsync(1_000);
    await atendimento;

    expect(fakes.pedidosDeClaim).toBe(0);
    expect(fakes.wsAbertos).toBe(0);
    await handleChannelDestroyed({ type: "ChannelDestroyed", channel: { id: CANAL } } as never);
    expect(fakes.linha).toMatchObject({ status: "ended", end_reason: "timeout" });
    expect(fakes.eventos).toHaveLength(1);
  });

  it("undoes a successful claim when the caller disconnected before the database responded", async () => {
    fakes.espera.claim = 1_000;
    const socket = socketDeBrinquedo();
    const atendimento = handleAudioSocketConnection(socket as never, CANAL, Buffer.alloc(0));
    await vi.advanceTimersByTimeAsync(100);
    expect(fakes.linha.status).toBe("connected");
    disconnect(socket);
    await handleChannelDestroyed({ type: "ChannelDestroyed", channel: { id: CANAL } } as never);
    await vi.advanceTimersByTimeAsync(1_000);
    await atendimento;

    expect(fakes.wsAbertos).toBe(0);
    expect(fakes.linha).toMatchObject({ status: "ended", end_reason: "timeout", answered_at: null, handled_by: null });
    expect(fakes.eventos).toHaveLength(1);
  });
});
