// @vitest-environment node
import type pg from "pg";
import { describe, expect, it, vi } from "vitest";

import { despacharEventoWacalls, type WacallsSessionMap } from "./events-bridge";

const log = () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() });

const cacheComSessao = () =>
  new Map<string, WacallsSessionMap>([
    ["sessao-wacalls-1", { channelSessionId: "canal-1", organizationId: "org-1" }],
  ]);

const poolVazio = () =>
  ({ query: vi.fn().mockResolvedValue({ rows: [], rowCount: 0 }) }) as unknown as pg.Pool;

describe("ponte WaCalls — evento `incoming` chama o atendimento pelo agente", () => {
  it("entrega a recebida ao caminho do agente com organização, sessão e chamada", async () => {
    const pool = poolVazio();
    const atender = vi.fn().mockResolvedValue(undefined);
    const diario = log();

    await despacharEventoWacalls(
      pool,
      cacheComSessao(),
      JSON.stringify({
        type: "incoming",
        sessionId: "sessao-wacalls-1",
        id: "call-wacalls-1",
        peer: "5511999999999@s.whatsapp.net",
      }),
      diario as never,
      { atenderChamadaRecebida: atender },
    );

    expect(atender).toHaveBeenCalledTimes(1);
    expect(atender).toHaveBeenCalledWith({
      organizationId: "org-1",
      wacallsSessionId: "sessao-wacalls-1",
      wacallsCallId: "call-wacalls-1",
    });
    expect(pool.query).toHaveBeenCalledTimes(1);
  });

  it("falha no atendimento não derruba o processamento do evento", async () => {
    const pool = poolVazio();
    const atender = vi.fn().mockRejectedValue(new Error("boom"));
    const diario = log();

    await expect(
      despacharEventoWacalls(
        pool,
        cacheComSessao(),
        JSON.stringify({
          type: "incoming",
          sessionId: "sessao-wacalls-1",
          id: "call-wacalls-2",
          peer: "5511999999999@s.whatsapp.net",
        }),
        diario as never,
        { atenderChamadaRecebida: atender },
      ),
    ).resolves.toBeUndefined();

    expect(diario.error).toHaveBeenCalled();
  });

  it("sem o caminho injetado, o evento segue como antes", async () => {
    const pool = poolVazio();
    const diario = log();

    await despacharEventoWacalls(
      pool,
      cacheComSessao(),
      JSON.stringify({
        type: "incoming",
        sessionId: "sessao-wacalls-1",
        id: "call-wacalls-3",
        peer: "5511999999999@s.whatsapp.net",
      }),
      diario as never,
    );

    expect(pool.query).toHaveBeenCalledTimes(1);
    expect(diario.error).not.toHaveBeenCalled();
  });
});
