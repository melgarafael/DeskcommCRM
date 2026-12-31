/**
 * #5593 — o turno pulado pela pausa DEIXA RASTRO.
 *
 * Com o lead em passagem para humano, o `inbound_turn` vira no-op no começo do
 * handler. Antes, só logava; a mensagem do cliente ficava sem resposta e nada
 * a lembrava na devolução ao automático. Agora o pulo grava o marcador
 * `inbound_pendente_na_pausa` na conversa, que a retomada lê
 * (lib/escalacao/retomada-ao-devolver.ts).
 *
 * NÃO prova: Postgres real (o UPDATE vai a um dublê de pool) nem a devolução —
 * essa está em lib/escalacao/retomada-ao-devolver.test.ts.
 */
import { describe, expect, it, vi } from "vitest";

import { createInboundTurnHandler, type InboundTurnDeps } from "@/lib/agent-engine/agent/inbound-turn";
import type { JobRow } from "@/lib/agent-engine/queue/queue";
import { CHAVE_PENDENCIA_NA_PAUSA, marcarPendenciaNaPausa } from "@/lib/escalacao/pendencia-na-pausa";

const ORG = "00000000-0000-4000-8000-000000000001";
const CONTATO = "00000000-0000-4000-8000-000000000002";
const CONVERSA = "00000000-0000-4000-8000-000000000003";
const SESSAO = "00000000-0000-4000-8000-000000000004";
const MSG = "00000000-0000-4000-8000-000000000005";
const EVENTO = "00000000-0000-4000-8000-000000000006";

function job(kind: string): JobRow {
  return {
    id: "00000000-0000-4000-8000-0000000000aa",
    organization_id: ORG,
    contact_id: CONTATO,
    kind,
    source_event_id: EVENTO,
    payload: {
      conversation_id: CONVERSA,
      contact_id: CONTATO,
      channel_session_id: SESSAO,
      inbound_message_id: MSG,
      crm_event_id: EVENTO,
    },
    status: "running",
    priority: 0,
    run_after: new Date(),
    attempts: 1,
  } as unknown as JobRow;
}

function poolEmHandoff() {
  const query = vi.fn(async (sql: string, _params?: unknown[]) => {
    if (/as handoff/.test(sql)) return { rows: [{ handoff: true }], rowCount: 1 };
    return { rows: [], rowCount: 1 };
  });
  return { query };
}

function gravacoesDoMarcador(query: ReturnType<typeof poolEmHandoff>["query"]) {
  return query.mock.calls.filter(([sql, params]) =>
    /update conversations/.test(sql) && (params ?? []).includes(CHAVE_PENDENCIA_NA_PAUSA),
  );
}

describe("inbound_turn pulado pela pausa grava a pendência na conversa", () => {
  it("o handler, com o lead em handoff, grava o marcador com a mensagem e o evento do job", async () => {
    const pool = poolEmHandoff();
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
    const handler = createInboundTurnHandler({ log, knobs: {} } as unknown as InboundTurnDeps);

    await handler(job("inbound_turn"), pool as never, { workerId: "w" });

    expect(log.info).toHaveBeenCalledWith("turno pulado — lead em handoff humano (bot silenciado)", expect.anything());
    const gravacoes = gravacoesDoMarcador(pool.query);
    expect(gravacoes, "o turno pulado não deixou pendência na conversa").toHaveLength(1);
    expect(gravacoes[0]![1]).toEqual([ORG, CONVERSA, CHAVE_PENDENCIA_NA_PAUSA, MSG, EVENTO]);
    // A hora é a do banco, a mesma régua do `created_at` da mensagem.
    expect(gravacoes[0]![0]).toMatch(/'at', now\(\)/);
  });

  it("controle: só o inbound_turn deixa pendência (follow-up pulado não é mensagem do cliente)", async () => {
    const pool = poolEmHandoff();
    expect(await marcarPendenciaNaPausa(pool as never, job("followup_turn"))).toBe(false);
    expect(pool.query).not.toHaveBeenCalled();
  });
});
