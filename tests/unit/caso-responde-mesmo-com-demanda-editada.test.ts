import { describe, expect, it } from "vitest";
import type { Pool } from "pg";

import { guardServiceEffect, withServiceJob } from "@/lib/atendimento/fronteira-server";
import {
  motivoDoCasoForaDaFronteira,
  StaleServiceBoundaryError,
  type CurrentServiceBoundary,
  type ServiceBoundary,
} from "@/lib/atendimento/fronteira";
import { createCaseReplyTurnHandler } from "@/lib/agent-engine/agent/case-reply-turn";
import { registrarRetornoNaoEnviado } from "@/lib/agent-engine/agent/human-cases";
import type { JobRow } from "@/lib/agent-engine/queue/queue";

/**
 * #5336 — o retorno humano que sumia quando a demanda mudava antes do envio.
 *
 * `demandas.revision` sobe a cada edição de próximo passo/prazo
 * (`fn_demanda_revision`, 0222) e NÃO troca o atendimento. A fronteira comparava
 * essa revisão como SNAPSHOT e invalidava o `case_reply_turn` já enfileirado: o
 * turno terminava sem enviar e a equipe achava que havia respondido.
 *
 * Depois do conserto o turno do caso compara a REFERÊNCIA ESTÁVEL (organização,
 * contato, conversa, `service_revision` e ID da demanda) e, quando ainda assim
 * não pode enviar, o motivo vai para a timeline do caso.
 *
 * Sem o conserto o primeiro teste falha com `StaleServiceBoundaryError` e a
 * lista de envios fica vazia; o quinto falha porque o handler não registra nada.
 */

const ORG = "11111111-1111-4111-8111-111111111111";
const CONTACT = "22222222-2222-4222-8222-222222222222";
const CONV = "33333333-3333-4333-8333-333333333333";
const CASO = "44444444-4444-4444-8444-444444444444";
const DEMANDA = "55555555-5555-4555-8555-555555555555";
const OUTRA_DEMANDA = "66666666-6666-4666-8666-666666666666";

/** Fronteira capturada quando o caso abriu: revisão 3 da demanda. */
const FRONTEIRA_DO_CASO: ServiceBoundary = {
  organization_id: ORG,
  contact_id: CONTACT,
  conversation_id: CONV,
  service_revision: 4,
  demanda_id: DEMANDA,
  demanda_revision: 3,
};

/** O MESMO atendimento agora, com próximo passo e prazo editados (revisão 9). */
const FRONTEIRA_COM_DEMANDA_EDITADA: CurrentServiceBoundary = {
  ...FRONTEIRA_DO_CASO,
  demanda_revision: 9,
  status: "ai_handling",
  demanda_fechada_em: null,
};

function poolQueResponde(fronteira: CurrentServiceBoundary): Pool {
  return {
    query: async (sql: string) => {
      if (sql.includes("from conversations c left join demandas d")) return { rows: [fronteira] };
      if (sql.includes("fn_autonomous_turn_revoked")) return { rows: [{ current: true }] };
      return { rows: [] };
    },
  } as unknown as Pool;
}

function jobDeRetorno(boundary: ServiceBoundary): JobRow {
  return {
    id: "77777777-7777-4777-8777-777777777777",
    organization_id: ORG,
    contact_id: CONTACT,
    kind: "case_reply_turn",
    source_event_id: null,
    payload: { case_id: CASO, action: "resolved", body: "cliente liberado", service_boundary: boundary },
    status: "running",
    priority: 100,
    run_after: new Date(),
    attempts: 0,
    max_attempts: 5,
    last_error: null,
    locked_by: "worker-de-prova",
    claim_acquired_at: "2026-11-28 12:00:00.123456+00",
    locked_at: new Date(),
    created_at: new Date(),
  } as unknown as JobRow;
}

describe("case_reply_turn — demanda editada antes do envio", () => {
  it("entrega o texto mesmo com próximo passo e prazo alterados depois do enfileiramento", async () => {
    const envios: string[] = [];

    await withServiceJob(
      poolQueResponde(FRONTEIRA_COM_DEMANDA_EDITADA),
      jobDeRetorno(FRONTEIRA_DO_CASO),
      async () => {
        // O envio do turno roda sob o guarda de efeito — é ele que vetava o
        // send_message e deixava o turno terminar sem nada sair.
        await guardServiceEffect();
        envios.push("send_message");
      },
    );

    expect(envios).toEqual(["send_message"]);
  });

  it("demanda TROCADA de verdade continua barrada — o texto não vai para outro atendimento", async () => {
    const pool = poolQueResponde({
      ...FRONTEIRA_COM_DEMANDA_EDITADA,
      demanda_id: OUTRA_DEMANDA,
      service_revision: 5,
    });
    const envios: string[] = [];

    await expect(
      withServiceJob(pool, jobDeRetorno(FRONTEIRA_DO_CASO), async () => {
        envios.push("send_message");
      }),
    ).rejects.toBeInstanceOf(StaleServiceBoundaryError);
    expect(envios).toEqual([]);
  });

  it("o motivo da recusa é nomeável: edição da demanda não é motivo; troca e encerramento são", () => {
    expect(motivoDoCasoForaDaFronteira(FRONTEIRA_DO_CASO, FRONTEIRA_COM_DEMANDA_EDITADA)).toBeNull();
    expect(
      motivoDoCasoForaDaFronteira(FRONTEIRA_DO_CASO, {
        ...FRONTEIRA_COM_DEMANDA_EDITADA,
        demanda_id: OUTRA_DEMANDA,
      }),
    ).toBe("demanda_trocada");
    expect(
      motivoDoCasoForaDaFronteira(FRONTEIRA_DO_CASO, {
        ...FRONTEIRA_COM_DEMANDA_EDITADA,
        status: "closed",
      }),
    ).toBe("atendimento_encerrado");
  });

  it("quando não envia, grava o motivo na timeline do caso (nunca silêncio)", async () => {
    const inserts: Array<{ sql: string; params: unknown[] }> = [];
    const db = {
      query: async (sql: string, params: unknown[]) => {
        inserts.push({ sql, params });
        return { rows: [], rowCount: 1 };
      },
    } as unknown as Pool;

    const registrado = await registrarRetornoNaoEnviado(db, ORG, CASO, 'o caso está em "escalated"');

    expect(registrado).toBe(true);
    expect(inserts).toHaveLength(1);
    expect(inserts[0]!.sql).toContain("insert into agent_case_events");
    expect(inserts[0]!.sql).toContain("'agent_noted'");
    expect(inserts[0]!.sql).toContain("'system'");
    expect(String(inserts[0]!.params[2])).toContain(
      'Retorno ao cliente NÃO enviado: o caso está em "escalated"',
    );
  });

  it("o handler do job não termina calado: caso em status inesperado deixa o motivo registrado", async () => {
    const inserts: Array<{ sql: string; params: unknown[] }> = [];
    // Primeira consulta: caso em `escalated` (o status esperado para `resolved`
    // é `resolved`) — antes do conserto era um `return` mudo, sem rastro.
    const pool = {
      query: async (sql: string, params: unknown[]) => {
        if (sql.includes("from agent_cases ac")) {
          return { rows: [{ status: "escalated", conversation_id: CONV, channel_session_id: null }] };
        }
        inserts.push({ sql, params });
        return { rows: [], rowCount: 1 };
      },
    } as unknown as Pool;
    const log = { info: () => undefined, warn: () => undefined, error: () => undefined } as never;

    const handler = createCaseReplyTurnHandler({ log } as never);
    await handler(jobDeRetorno(FRONTEIRA_DO_CASO), pool, { workerId: "worker-de-prova" });

    expect(inserts).toHaveLength(1);
    expect(inserts[0]!.sql).toContain("insert into agent_case_events");
    expect(String(inserts[0]!.params[2])).toContain("Retorno ao cliente NÃO enviado:");
    expect(String(inserts[0]!.params[2])).toContain('está em "escalated"');
  });
});
