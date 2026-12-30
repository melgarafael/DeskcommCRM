/**
 * A pessoa fala por cima e a IA se cala: o áudio que já estava na fila não toca, o que ainda
 * chegar daquela fala também não, e a API fica sabendo até onde ela foi ouvida.
 *
 * SABOTAGEM: tirar o `calarParaOuvir()` do `speech_started` derruba os dois primeiros casos.
 */
import { EventEmitter } from "node:events";
import type { Socket } from "node:net";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fakes = vi.hoisted(() => ({ ws: null as (EventEmitter & { send: ReturnType<typeof vi.fn> }) | null }));
vi.mock("ws", async () => {
  const { EventEmitter: Emissor } = await import("node:events");
  class FakeWs extends Emissor {
    static OPEN = 1;
    readyState = 1;
    send = vi.fn();
    close = vi.fn();
    constructor() {
      super();
      fakes.ws = this as never;
    }
  }
  return { default: FakeWs };
});

import { AudioSocketCallBridge } from "./audioSocketBridge";

class SocketFalso extends EventEmitter {
  destroyed = false;
  setNoDelay = vi.fn();
  write = vi.fn();
  end = vi.fn();
}

const evento = (e: object) => fakes.ws!.emit("message", Buffer.from(JSON.stringify(e)));
/** 1 s de fala: 8000 bytes de µ-law que não são silêncio. */
const fala = (item_id: string) =>
  evento({ type: "response.output_audio.delta", item_id, content_index: 0, delta: Buffer.alloc(8000, 0x10).toString("base64") });
const quadrosComSom = (s: SocketFalso) =>
  s.write.mock.calls.filter(([q]) => (q as Buffer).subarray(3).some((b) => b !== 0)).length;
const truncados = () =>
  fakes.ws!.send.mock.calls.map(([m]) => JSON.parse(m as string)).filter((m) => m.type === "conversation.item.truncate");

let socket: SocketFalso;
let ponte: AudioSocketCallBridge;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("OPENAI_API_KEY", "teste");
  socket = new SocketFalso();
  ponte = new AudioSocketCallBridge(socket as unknown as Socket, {
    callId: "c1",
    agentInstructions: "x",
    knowledgeSourceIdsPromise: Promise.resolve([]),
    onTranscriptTurn: vi.fn(),
    onCallEnded: vi.fn(),
  } as never);
  evento({ type: "response.created" });
  fala("item-1");
  vi.advanceTimersByTime(200);
});
afterEach(() => {
  ponte.close();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("a pessoa interrompe a IA", () => {
  it("o que estava na fila não toca mais", () => {
    expect(quadrosComSom(socket)).toBe(10);
    evento({ type: "input_audio_buffer.speech_started" });
    vi.advanceTimersByTime(1_000);
    expect(quadrosComSom(socket)).toBe(10);
  });

  it("conta à API até onde a pessoa ouviu", () => {
    evento({ type: "input_audio_buffer.speech_started" });
    expect(truncados()).toEqual([
      { type: "conversation.item.truncate", item_id: "item-1", content_index: 0, audio_end_ms: 200 },
    ]);
  });

  it("o resto da fala cortada não toca, e a resposta seguinte toca", () => {
    evento({ type: "input_audio_buffer.speech_started" });
    fala("item-1");
    vi.advanceTimersByTime(400);
    expect(quadrosComSom(socket)).toBe(10);
    evento({ type: "response.created" });
    fala("item-2");
    vi.advanceTimersByTime(200);
    expect(quadrosComSom(socket)).toBe(20);
  });

  it("fala que terminou inteira não é cortada", () => {
    vi.advanceTimersByTime(1_000);
    evento({ type: "response.done" });
    evento({ type: "input_audio_buffer.speech_started" });
    expect(truncados()).toEqual([]);
  });
});
