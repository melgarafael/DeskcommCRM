/**
 * O IDIOMA DA TRANSCRIÇÃO DA LIGAÇÃO (#6030).
 *
 * Duas metades, como no resto do worker: a função PURA que traduz
 * `organizations.locale` para o código que o Whisper espera, e a PONTE que
 * põe esse código no `session.update` — o payload que vai de verdade para a
 * OpenAI. Só a segunda prova que a primeira está ligada em algo.
 *
 * O que continua igual de propósito: o modelo (`whisper-1`) e a FIXAÇÃO do
 * idioma. A issue não pede detecção automática de volta — sem `language`, o
 * Whisper re-detecta a cada trecho e troca de idioma no meio da ligação.
 *
 * SABOTAGEM: trocar `language: idiomaDaTranscricao(this.ctx.locale)` pelo
 * literal `"pt"` deixa o caso `es-AR` VERMELHO e os demais verdes — é o
 * experimento registrado em /root/workspace/10039-6030-sabotagem.log.
 */
import { EventEmitter } from "node:events";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fakes = vi.hoisted(() => ({
  ultimoWs: null as (EventEmitter & { send: ReturnType<typeof vi.fn>; readyState: number }) | null,
}));

// WebSocket de brinquedo: nenhum byte sai para a OpenAI.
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

import { AudioSocketCallBridge, type AudioSocketCallContext } from "./audioSocketBridge";
import { idiomaDaTranscricao } from "./idioma-da-transcricao";

describe("idiomaDaTranscricao: locale da organização → código do Whisper", () => {
  it("nulo cai no reserva: pt", () => {
    expect(idiomaDaTranscricao(null)).toBe("pt");
  });

  it("pt-BR vira pt (o modelo não recebe a tag regional)", () => {
    expect(idiomaDaTranscricao("pt-BR")).toBe("pt");
  });

  it("es-AR vira es", () => {
    expect(idiomaDaTranscricao("es-AR")).toBe("es");
  });

  it("en-US vira en", () => {
    expect(idiomaDaTranscricao("en-US")).toBe("en");
  });

  it("fr-CA vira fr", () => {
    expect(idiomaDaTranscricao("fr-CA")).toBe("fr");
  });

  it("idioma desconhecido (de-DE) cai no reserva: pt", () => {
    expect(idiomaDaTranscricao("de-DE")).toBe("pt");
  });

  it("string vazia cai no reserva: pt", () => {
    expect(idiomaDaTranscricao("")).toBe("pt");
  });
});

function socketDeBrinquedo() {
  const s = new EventEmitter() as EventEmitter & Record<string, unknown>;
  s.setNoDelay = vi.fn();
  s.write = vi.fn();
  s.end = vi.fn();
  s.destroy = vi.fn();
  s.destroyed = false;
  return s;
}

let ponte: AudioSocketCallBridge | null = null;
afterEach(() => {
  ponte?.close();
  ponte = null;
});
beforeEach(() => {
  fakes.ultimoWs = null;
});

/**
 * Abre a ponte com o contexto de uma ligação e devolve o `transcription` do
 * `session.update` — exatamente o que o Whisper recebe.
 * `locale` ausente do objeto = contexto sem o campo (os testes antigos).
 */
async function transcriptionDaSessao(locale?: string | null) {
  const socket = socketDeBrinquedo();
  const contexto: AudioSocketCallContext = {
    callId: "call1",
    organizationId: "org1",
    agentInstructions: "Você é a Ana.",
    voice: "marin",
    voiceSpeed: 1,
    voiceModel: "gpt-realtime",
    apiKey: "sk-teste",
    onTranscriptTurn: () => {},
    onCallEnded: () => {},
    knowledgeSourceIdsPromise: Promise.resolve([]),
    searchKnowledge: async () => ({ trechos: [] }),
    ...(locale === undefined ? {} : { locale }),
  };
  ponte = new AudioSocketCallBridge(socket as never, contexto);

  fakes.ultimoWs!.emit("open");
  await vi.waitFor(() => expect(fakes.ultimoWs!.send.mock.calls.length).toBeGreaterThan(0));

  const sessao = JSON.parse(fakes.ultimoWs!.send.mock.calls[0]![0] as string) as {
    session: { audio: { input: { transcription: { model: string; language: string } } } };
  };
  return sessao.session.audio.input.transcription;
}

describe("a ponte manda o idioma da organização no payload da sessão", () => {
  it("organização em espanhol (es-AR): language es, modelo whisper-1 intacto", async () => {
    const transcription = await transcriptionDaSessao("es-AR");
    expect(transcription).toEqual({ model: "whisper-1", language: "es" });
  });

  it("contexto SEM o campo (como os testes antigos montam): language pt", async () => {
    const transcription = await transcriptionDaSessao();
    expect(transcription).toEqual({ model: "whisper-1", language: "pt" });
  });

  it("locale nulo no banco: language pt", async () => {
    const transcription = await transcriptionDaSessao(null);
    expect(transcription).toEqual({ model: "whisper-1", language: "pt" });
  });
});
