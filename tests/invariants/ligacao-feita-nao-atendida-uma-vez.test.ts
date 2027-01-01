import { randomUUID } from "node:crypto";

import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

/**
 * O AVISO REPETIDO DA LIGAÇÃO FEITA NÃO ATENDIDA GRAVA UMA LINHA SÓ (migration 9824).
 *
 * A rota `POST /api/v1/voice/ligacao-feita-nao-atendida` trata o `23505` como
 * "já publicado", e os testes dela simulam esse código. Este arquivo mede o que
 * os outros não medem: que o índice único parcial
 * `event_log_ligacao_feita_nao_atendida_unica` existe e recusa a segunda linha
 * do mesmo `call_id` na mesma organização, que deixa passar o mesmo `call_id`
 * em outra organização e que não alcança outros tipos de evento.
 *
 * As UUIDs são fixas (namespace `f7f7f7f7`) e nascem com `on conflict do
 * nothing`, para o arquivo rodar de novo no mesmo banco sem duplicar.
 *
 * SABOTAGEM: apagar o índice (`drop index event_log_ligacao_feita_nao_atendida_unica`)
 * deixa vermelho o primeiro caso, porque a segunda linha entra.
 */
const ORG = "f7f7f7f7-0000-4000-8000-000000000001";
const OUTRA_ORG = "f7f7f7f7-0000-4000-8000-000000000002";
const CONTATO = "f7f7f7f7-3333-4000-8000-000000000001";
const EVENTO = "voice_call.outbound_unanswered";

const pool = new Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
  max: 3,
});

function inserir(org: string, callId: string, eventType: string = EVENTO) {
  return pool.query(
    `insert into event_log(organization_id,event_type,entity_kind,entity_id,payload)
     values ($1,$2,'contact',$3,$4)`,
    [org, eventType, CONTATO, JSON.stringify({ contact_id: CONTATO, call_id: callId, end_reason: "no_answer" })],
  );
}

async function codigoDoErro(promessa: Promise<unknown>): Promise<string | null> {
  try {
    await promessa;
    return null;
  } catch (erro) {
    return (erro as { code?: string }).code ?? "sem_codigo";
  }
}

beforeAll(async () => {
  await pool.query(
    `insert into organizations(id,slug,legal_name,display_name) values
       ($1,'lfna-inv','LFNA Invariant','LFNA Inv'),($2,'lfna-outra','Outra LFNA','Outra LFNA')
     on conflict do nothing`,
    [ORG, OUTRA_ORG],
  );
});

beforeEach(async () => {
  await pool.query("delete from event_log where organization_id = any($1::uuid[])", [[ORG, OUTRA_ORG]]);
});

afterAll(async () => {
  await pool.query("delete from event_log where organization_id = any($1::uuid[])", [[ORG, OUTRA_ORG]]);
  await pool.end();
});

describe("event_log_ligacao_feita_nao_atendida_unica", () => {
  it("o mesmo call_id duas vezes na mesma organização: a segunda falha com 23505", async () => {
    const callId = randomUUID();

    expect(await codigoDoErro(inserir(ORG, callId))).toBeNull();
    expect(await codigoDoErro(inserir(ORG, callId))).toBe("23505");

    const { rows } = await pool.query(
      "select count(*)::int as n from event_log where organization_id=$1 and event_type=$2 and payload->>'call_id'=$3",
      [ORG, EVENTO, callId],
    );
    expect(rows[0].n).toBe(1);
  });

  it("o mesmo call_id em outra organização passa", async () => {
    const callId = randomUUID();

    expect(await codigoDoErro(inserir(ORG, callId))).toBeNull();
    expect(await codigoDoErro(inserir(OUTRA_ORG, callId))).toBeNull();
  });

  it("call_ids diferentes na mesma organização passam", async () => {
    expect(await codigoDoErro(inserir(ORG, randomUUID()))).toBeNull();
    expect(await codigoDoErro(inserir(ORG, randomUUID()))).toBeNull();
  });

  it("o índice é parcial: outro tipo de evento com o mesmo call_id não é recusado", async () => {
    const callId = randomUUID();

    expect(await codigoDoErro(inserir(ORG, callId))).toBeNull();
    expect(await codigoDoErro(inserir(ORG, callId, "voice_call.missed"))).toBeNull();
    expect(await codigoDoErro(inserir(ORG, callId, "voice_call.missed"))).toBeNull();
  });
});
