/**
 * O FIO: falha ao abrir a sessão de voz encerra UMA ligação, e nunca o
 * processo; e enquanto a sessão abre, a linha recebe silêncio.
 *
 * O `ws` aqui é o DE VERDADE, contra um servidor local: o defeito visto ao vivo
 * (`WebSocket was closed before the connection was established` sem listener)
 * nasce do comportamento da biblioteca, que um dublê não reproduz.
 * SABOTAGEM: remover o listener de `error` da ponte = exceção não tratada, e o
 * vitest reprova a rodada; remover o `handleEnd` da recusa = o caso 401 vermelho.
 */
import { EventEmitter } from "node:events";
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";

import { afterEach, describe, expect, it, vi } from "vitest";

let porta = 0;
vi.mock("./destino-da-voz", () => ({
  sessaoDeVoz: () => ({ url: `ws://127.0.0.1:${porta}/realtime`, headers: {}, modelo: "m" }),
}));

import { AudioSocketCallBridge } from "./audioSocketBridge";
import { QUADRO_DE_SILENCIO } from "./linha-viva";

function socketDeBrinquedo() {
  const s = new EventEmitter() as EventEmitter & Record<string, unknown>;
  s.setNoDelay = vi.fn();
  s.write = vi.fn();
  s.end = vi.fn();
  s.destroyed = false;
  return s;
}

let servidor: http.Server | null = null;
// Depois do upgrade o soquete sai do controle do servidor HTTP: fecha-se à mão.
let abertos: Duplex[] = [];
let ponte: AudioSocketCallBridge | null = null;
afterEach(async () => {
  ponte?.close();
  ponte = null;
  for (const s of abertos) s.destroy();
  abertos = [];
  await new Promise((r) => (servidor ? servidor.close(r) : r(null)));
  servidor = null;
});

async function abrir(aoPedirUpgrade: (s: Duplex) => void) {
  servidor = http.createServer();
  servidor.on("upgrade", (_req, s) => {
    s.on("error", () => {});
    abertos.push(s);
    aoPedirUpgrade(s);
  });
  await new Promise<void>((r) => servidor!.listen(0, "127.0.0.1", r));
  porta = (servidor.address() as AddressInfo).port;
  const socket = socketDeBrinquedo();
  const onCallEnded = vi.fn();
  ponte = new AudioSocketCallBridge(socket as never, {
    callId: "call1",
    organizationId: "org1",
    agentInstructions: "",
    voice: "marin",
    voiceSpeed: 1,
    voiceModel: "gpt-realtime",
    onTranscriptTurn: () => {},
    onCallEnded,
    knowledgeSourceIdsPromise: Promise.resolve([]),
    searchKnowledge: async () => ({ trechos: [] }),
  });
  return { ponte, socket, onCallEnded };
}

describe("ponte de voz: abertura da sessão", () => {
  it("manda silêncio enquanto a sessão não abre", async () => {
    const { socket } = await abrir(() => {});
    await vi.waitFor(() => expect(vi.mocked(socket.write as never)).toHaveBeenCalledWith(QUADRO_DE_SILENCIO));
  });

  it("sobra de áudio menor que um quadro não interrompe o silêncio", async () => {
    const { ponte, socket } = await abrir(() => {});
    (ponte as unknown as { outboundQueue: Buffer }).outboundQueue = Buffer.alloc(100, 1);
    vi.mocked(socket.write as never as ReturnType<typeof vi.fn>).mockClear();
    await vi.waitFor(() => expect(vi.mocked(socket.write as never)).toHaveBeenCalledWith(QUADRO_DE_SILENCIO));
  });

  it("quem ligou desiste antes de abrir: encerra uma vez, sem derrubar o processo", async () => {
    const { ponte, socket, onCallEnded } = await abrir(() => {});
    socket.emit("close");
    await new Promise((r) => setTimeout(r, 50));
    expect(onCallEnded).toHaveBeenCalledTimes(1);
    expect(ponte.usoDaSessao().erro).toBeNull();
  });

  it("sessão recusada (401) encerra a ligação e guarda o motivo", async () => {
    const { ponte, socket, onCallEnded } = await abrir((s) =>
      s.end("HTTP/1.1 401 Unauthorized\r\nContent-Length: 6\r\nConnection: close\r\n\r\nrecusa"),
    );
    await vi.waitFor(() => expect(onCallEnded).toHaveBeenCalledTimes(1));
    expect(ponte.usoDaSessao().erro).toEqual({ message: "handshake rejeitado: recusa", status: 401 });
    expect(socket.end).toHaveBeenCalled();
  });

  it("conexão derrubada no meio da abertura encerra a ligação com o erro", async () => {
    const { ponte, onCallEnded } = await abrir((s) => s.destroy());
    await vi.waitFor(() => expect(onCallEnded).toHaveBeenCalledTimes(1));
    expect(ponte.usoDaSessao().erro?.message).toBeTruthy();
  });
});
