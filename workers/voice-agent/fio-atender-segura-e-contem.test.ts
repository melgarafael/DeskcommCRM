/**
 * TESTE DO FIO: a metade do conserto que mora em `handleAudioSocketConnection`
 * (index.ts), e não na ponte.
 *
 * 1. Enquanto o banco responde, a linha recebe silêncio. O `AudioSocket()` do
 *    Asterisk desliga depois de 2 s sem áudio, e a leitura de `voice_calls`
 *    acontece antes de a ponte existir.
 * 2. Uma exceção ao atender encerra ESTA ligação. Antes, a rejeição subia sem
 *    dono e derrubava o processo com todas as outras ligações.
 *
 * SABOTAGENS (medidas na execução do #6796):
 * - tirar `segurarLinha(socket)` = "segura a linha" fica vermelho;
 * - tirar o `soltarLinha()` do `finally` = o silêncio não para depois do fim;
 * - tirar o `catch` = "contém a exceção" fica vermelho (a promessa rejeita).
 */
import { EventEmitter } from "node:events";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MS_DO_QUADRO, QUADRO_DE_SILENCIO } from "./linha-viva";

const fakes = vi.hoisted(() => ({
  esperaDoBanco: 0,
  falhaDoBanco: null as Error | null,
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: () => {
      const consulta = {
        select: () => consulta,
        eq: () => consulta,
        single: () =>
          new Promise((ok, falha) => {
            setTimeout(() => {
              if (fakes.falhaDoBanco) falha(fakes.falhaDoBanco);
              else ok({ data: { id: "chamada-1", organization_id: "org-1", status: "ended", end_reason: "declined" }, error: null });
            }, fakes.esperaDoBanco);
          }),
      };
      return consulta;
    },
  }),
}));
vi.mock("@/lib/voip/ariClient", () => ({
  connectAriEvents: () => undefined,
  hangupChannel: () => undefined,
  setChannelVariable: () => undefined,
  continueDialplan: () => undefined,
}));
vi.mock("@/lib/ai/agents", () => ({ getActiveVoiceAgent: async () => null }));
vi.mock("@/lib/ai/knowledge/busca", () => ({
  buscarConhecimento: async () => ({ trechos: [] }),
  resolverAcervoDoAgente: async () => [],
}));
vi.mock("@/lib/organizacao/operante", () => ({ ehOperante: () => true }));
vi.mock("@/lib/ai/usage/registrar-chamada", () => ({ registrarChamadaDeIa: async () => undefined }));

import { handleAudioSocketConnection } from "./index";

function socketDeBrinquedo() {
  return Object.assign(new EventEmitter(), { write: vi.fn(), end: vi.fn(), destroyed: false, writableEnded: false });
}

const silencios = (socket: { write: ReturnType<typeof vi.fn> }) =>
  socket.write.mock.calls.filter(([quadro]) => quadro === QUADRO_DE_SILENCIO).length;

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  fakes.esperaDoBanco = 0;
  fakes.falhaDoBanco = null;
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("handleAudioSocketConnection segura a linha e contém a falha", () => {
  it("segura a linha com silêncio enquanto o banco responde, e para quando a ligação acaba", async () => {
    fakes.esperaDoBanco = 1000;
    const socket = socketDeBrinquedo();
    const atendimento = handleAudioSocketConnection(socket as never, "uuid-1", Buffer.alloc(0));

    await vi.advanceTimersByTimeAsync(500);
    // 500 ms de banco = 25 quadros de 20 ms; bem antes dos 2 s do Asterisk.
    expect(silencios(socket)).toBeGreaterThanOrEqual(500 / MS_DO_QUADRO - 1);

    await vi.advanceTimersByTimeAsync(500);
    await atendimento;
    expect(socket.end).toHaveBeenCalledTimes(1);

    const aoEncerrar = silencios(socket);
    await vi.advanceTimersByTimeAsync(1000);
    expect(silencios(socket)).toBe(aoEncerrar);
  });

  it("contém a exceção ao atender: encerra só esta ligação, sem rejeitar", async () => {
    fakes.esperaDoBanco = 100;
    fakes.falhaDoBanco = new Error("banco fora");
    const socket = socketDeBrinquedo();
    const atendimento = handleAudioSocketConnection(socket as never, "uuid-1", Buffer.alloc(0));
    const resultado = atendimento.then(
      () => "resolveu",
      (err: unknown) => `rejeitou: ${err instanceof Error ? err.message : String(err)}`,
    );

    await vi.advanceTimersByTimeAsync(100);
    expect(await resultado).toBe("resolveu");
    expect(socket.end).toHaveBeenCalledTimes(1);

    const aoEncerrar = silencios(socket);
    await vi.advanceTimersByTimeAsync(1000);
    expect(silencios(socket)).toBe(aoEncerrar);
  });
});
