/**
 * O fio do silêncio: a ponte pergunta, se despede e desliga quando a pessoa
 * para de responder, e nunca enquanto alguém fala ou uma function roda.
 *
 * SABOTAGEM: tirar `this.vigiarSilencio()` do pacer derruba "pergunta..."; tirar
 * o `despedindoPorSilencio = false` do `speech_started` derruba "voltou a falar";
 * tirar o `desligarPorSilencio = false` do `speech_started` derruba "enquanto a
 * despedida ainda toca"; trocar `modeloPediuEncerrar()` por `endCallRequested =
 * true` derruba os casos de `encerrar_chamada` na despedida; não marcar a
 * despedida no pedido derruba "fala antes do response.created"; não desfazer a
 * marca no `error` da despedida derruba "a API recusou a despedida"; não consumir a
 * marca no `response.created` derruba "a resposta seguinte à despedida".
 */
import { EventEmitter } from "node:events";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fakes = vi.hoisted(() => ({
  ws: null as (EventEmitter & { send: ReturnType<typeof vi.fn> }) | null,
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
      fakes.ws = this as never;
    }
  }
  return { default: FakeWs };
});

import { AudioSocketCallBridge } from "./audioSocketBridge";

let ponte: AudioSocketCallBridge | null = null;
const encerrou = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  encerrou.mockClear();
});
afterEach(() => {
  ponte?.close();
  ponte = null;
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

async function abrir(segundos: string, searchKnowledge = async () => ({ trechos: [] as never[] })) {
  vi.stubEnv("VOICE_SILENCE_SECONDS", segundos);
  const socket = new EventEmitter() as EventEmitter & Record<string, unknown>;
  Object.assign(socket, { setNoDelay: vi.fn(), write: vi.fn(), end: vi.fn(), destroyed: false });
  ponte = new AudioSocketCallBridge(socket as never, {
    callId: "call1",
    organizationId: "org1",
    agentInstructions: "Você é a Ana.",
    voice: "marin",
    voiceSpeed: 1,
    voiceModel: "gpt-realtime",
    apiKey: "k",
    onTranscriptTurn: () => {},
    onCallEnded: encerrou,
    knowledgeSourceIdsPromise: Promise.resolve([]),
    searchKnowledge,
  });
  fakes.ws!.emit("open");
  await vi.advanceTimersByTimeAsync(20);
  fakes.ws!.send.mockClear();
}

const evento = (e: Record<string, unknown>) => fakes.ws!.emit("message", Buffer.from(JSON.stringify(e)));
const passar = (ms: number) => vi.advanceTimersByTimeAsync(ms);

/** Os avisos de silêncio enviados, na ordem. */
function avisos(): string[] {
  return fakes
    .ws!.send.mock.calls.map((c) => JSON.parse(c[0] as string) as { item?: { role?: string; content: { text: string }[] } })
    .filter((m) => m.item?.role === "system")
    .map((m) => m.item!.content[0]!.text);
}

/** A IA responde: 200 ms de áudio e o fim da resposta. */
function iaFala(output: unknown[] = [], transcricao?: string) {
  evento({ type: "response.created" });
  evento({ type: "response.output_audio.delta", delta: Buffer.alloc(1600).toString("base64") });
  if (transcricao) evento({ type: "response.output_audio_transcript.done", transcript: transcricao });
  evento({ type: "response.done", response: { status: "completed", output } });
}

/** O `event_id` com que a ponte pediu a despedida. */
function idDaDespedida(): string {
  const pedidos = fakes
    .ws!.send.mock.calls.map((c) => JSON.parse(c[0] as string) as { type: string; event_id?: string })
    .filter((m) => m.type === "response.create" && m.event_id);
  return pedidos.at(-1)!.event_id!;
}

const CHAMOU_ENCERRAR = [{ type: "function_call", name: "encerrar_chamada", call_id: "e1" }];

/** Silêncio até o aviso de despedida (a resposta à pergunta já tocou). */
async function ateADespedida() {
  await abrir("10");
  await passar(10_100);
  iaFala();
  await passar(10_400);
  expect(avisos()[1]).toContain("vai desligar");
}

/** A pessoa fala com o áudio da despedida ainda na fila: a ligação segue. */
async function pessoaFalaEALigacaoSegue() {
  await passar(100);
  evento({ type: "input_audio_buffer.speech_started" });
  evento({ type: "input_audio_buffer.speech_stopped" });
  await passar(11_000);
  expect(encerrou).not.toHaveBeenCalled();
  expect(avisos().at(-1)).toContain("ainda está na linha");
}

describe("ponte de voz: silêncio na linha", () => {
  it("pergunta, se despede e só desliga depois de tocar a despedida", async () => {
    await abrir("10");
    await passar(10_100);
    expect(avisos()).toHaveLength(1);
    expect(avisos()[0]).toContain("ainda está na linha");
    iaFala();
    await passar(10_400);
    expect(avisos()).toHaveLength(2);
    expect(avisos()[1]).toContain("vai desligar");
    expect(encerrou).not.toHaveBeenCalled();
    iaFala();
    await passar(100);
    expect(encerrou).not.toHaveBeenCalled();
    await passar(300);
    expect(encerrou).toHaveBeenCalledTimes(1);
  });

  it("a pessoa voltou a falar durante a despedida: a ligação continua", async () => {
    await abrir("10");
    await passar(10_100);
    iaFala();
    await passar(10_400);
    evento({ type: "response.created" });
    evento({ type: "input_audio_buffer.speech_started" });
    evento({ type: "response.done", response: { status: "cancelled", output: [] } });
    evento({ type: "input_audio_buffer.speech_stopped" });
    await passar(5_000);
    expect(encerrou).not.toHaveBeenCalled();
    await passar(5_100);
    expect(avisos().at(-1)).toContain("ainda está na linha");
  });

  it("a pessoa fala enquanto a despedida ainda toca, depois do response.done: a ligação continua", async () => {
    await abrir("10");
    await passar(10_100);
    iaFala();
    await passar(10_400);
    expect(avisos()[1]).toContain("vai desligar");
    // A ordem real: a despedida chega inteira (response.done) com o áudio ainda
    // na fila, e a pessoa reage ao que ouve, antes de a fila esvaziar.
    iaFala();
    await passar(100);
    evento({ type: "input_audio_buffer.speech_started" });
    evento({ type: "input_audio_buffer.speech_stopped" });
    await passar(1_000);
    expect(encerrou).not.toHaveBeenCalled();
    await passar(10_000);
    expect(encerrou).not.toHaveBeenCalled();
    expect(avisos().at(-1)).toContain("ainda está na linha");
  });

  it("a despedida chama encerrar_chamada e a pessoa fala enquanto ela toca: a ligação continua", async () => {
    await ateADespedida();
    iaFala(CHAMOU_ENCERRAR);
    await pessoaFalaEALigacaoSegue();
  });

  it("a despedida narra encerrar_chamada no texto e a pessoa fala enquanto ela toca: a ligação continua", async () => {
    await ateADespedida();
    iaFala([], "Não estou ouvindo ninguém, vou desligar. Até logo! (functions.encerrar_chamada)");
    await pessoaFalaEALigacaoSegue();
  });

  it("a pessoa fala antes do fim da despedida que chama encerrar_chamada: a ligação continua", async () => {
    await ateADespedida();
    evento({ type: "response.created" });
    evento({ type: "input_audio_buffer.speech_started" });
    evento({ type: "input_audio_buffer.speech_stopped" });
    evento({ type: "response.done", response: { status: "completed", output: CHAMOU_ENCERRAR } });
    await passar(11_000);
    expect(encerrou).not.toHaveBeenCalled();
  });

  it("a pessoa fala antes até do response.created da despedida que chama encerrar_chamada: a ligação continua", async () => {
    await ateADespedida();
    evento({ type: "input_audio_buffer.speech_started" });
    evento({ type: "input_audio_buffer.speech_stopped" });
    iaFala(CHAMOU_ENCERRAR);
    await passar(11_000);
    expect(encerrou).not.toHaveBeenCalled();
  });

  it("a resposta seguinte à despedida já desfeita pela fala: o encerrar_chamada dela derruba na hora", async () => {
    await ateADespedida();
    evento({ type: "input_audio_buffer.speech_started" });
    evento({ type: "input_audio_buffer.speech_stopped" });
    iaFala();
    iaFala(CHAMOU_ENCERRAR);
    await passar(500);
    expect(encerrou).toHaveBeenCalledTimes(1);
  });

  it("a API recusou a despedida: o encerrar_chamada da resposta comum seguinte não volta atrás", async () => {
    await ateADespedida();
    evento({ type: "error", error: { type: "invalid_request_error", event_id: idDaDespedida() } });
    evento({ type: "input_audio_buffer.speech_started" });
    evento({ type: "input_audio_buffer.speech_stopped" });
    iaFala(CHAMOU_ENCERRAR);
    await passar(100);
    evento({ type: "input_audio_buffer.speech_started" });
    await passar(300);
    expect(encerrou).toHaveBeenCalledTimes(1);
  });

  it("a resposta comum nasceu antes e a API recusou a despedida: o encerrar_chamada dela não volta atrás", async () => {
    await ateADespedida();
    evento({ type: "input_audio_buffer.speech_started" });
    evento({ type: "input_audio_buffer.speech_stopped" });
    evento({ type: "response.created" });
    evento({ type: "error", error: { type: "invalid_request_error", event_id: idDaDespedida() } });
    evento({ type: "response.output_audio.delta", delta: Buffer.alloc(1600).toString("base64") });
    evento({ type: "response.done", response: { status: "completed", output: CHAMOU_ENCERRAR } });
    await passar(400);
    expect(encerrou).toHaveBeenCalledTimes(1);
  });

  it("fora da despedida por silêncio, o encerrar_chamada do modelo não volta atrás", async () => {
    await abrir("10");
    iaFala(CHAMOU_ENCERRAR);
    await passar(100);
    evento({ type: "input_audio_buffer.speech_started" });
    await passar(300);
    expect(encerrou).toHaveBeenCalledTimes(1);
  });

  it("não interrompe enquanto a pessoa fala, nem enquanto a IA pensa", async () => {
    await abrir("10");
    evento({ type: "input_audio_buffer.speech_started" });
    await passar(30_000);
    evento({ type: "input_audio_buffer.speech_stopped" });
    evento({ type: "response.created" });
    await passar(30_000);
    expect(avisos()).toEqual([]);
  });

  it("não conta como silêncio o tempo de uma busca", async () => {
    let soltar: () => void = () => {};
    const busca = new Promise<{ trechos: never[] }>((ok) => (soltar = () => ok({ trechos: [] })));
    await abrir("10", () => busca);
    evento({
      type: "response.output_item.added",
      item: { type: "function_call", call_id: "f1", name: "consultar_conhecimento" },
    });
    evento({ type: "response.function_call_arguments.done", call_id: "f1", arguments: '{"pergunta":"preço"}' });
    await passar(30_000);
    expect(avisos()).toEqual([]);
    soltar();
    await passar(10_100);
    expect(avisos()).toHaveLength(1);
  });

  it("a API não respondeu a nenhum aviso: a linha cai mesmo assim", async () => {
    await abrir("10");
    await passar(30_200);
    expect(avisos()).toHaveLength(2);
    expect(encerrou).toHaveBeenCalledTimes(1);
  });

  it("sem a variável, nada muda: espera a pessoa", async () => {
    await abrir("");
    await passar(300_000);
    expect(avisos()).toEqual([]);
    expect(encerrou).not.toHaveBeenCalled();
  });
});
