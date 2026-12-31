import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";

import { decidirRajada } from "@/lib/agent-engine/edge/crm/debounce";
import { enforceHolds } from "@/lib/agent-engine/edge/crm/session-watchdog";
import { claimJobs, enqueueJob, faltaParaOProximoJob } from "@/lib/agent-engine/queue/queue";

/**
 * #6128 contra Postgres de verdade: o job RETIDO não é job VENCIDO.
 *
 * Por que invariante e não unidade: o defeito é a combinação de DUAS consultas —
 * o relógio da fila e o UPDATE que estende a janela da rajada — com o estado que
 * a retenção grava no meio delas. Um dublê que "decide" o que é vencido repete
 * no teste a mesma leitura que está sendo medida; aqui rodam o `faltaParaOProximoJob`,
 * o `claimJobs`, o `decidirRajada` e o `enforceHolds` reais, sobre as tabelas do
 * `baseline.sql`.
 *
 * O que a issue fixa como contrato, e o que cada caso abaixo mede:
 *
 *   1. com o job retido (`held_run_after` no payload, `run_after` finito — o que
 *      a corrida deixava para trás), o relógio NÃO responde 0 ms: ele responde o
 *      mesmo teto de 24 h que qualquer job retido. 0 ms é o worker girando a
 *      fila a cada 250 ms até o canal voltar;
 *   2. a retenção que cai entre o SELECT e o UPDATE da rajada não devolve
 *      horário finito ao job retido — o UPDATE acerta zero linhas e a decisão
 *      não afirma uma extensão que não houve;
 *   3. quando o canal volta, a liberação devolve o horário guardado e APAGA a
 *      marca: o job volta a ser elegível UMA vez (o segundo claim já não o vê).
 *
 * Nada aqui prova entrega em WhatsApp real: nenhuma mensagem é enviada, e a
 * garantia de que nada se perde nem sai em dobro continua sendo a do turno (ele
 * lê o histórico inteiro da conversa). O que se mede é a fila.
 */
if (!process.env.TEST_DB_CONTAINER) throw new Error("Rode por pnpm test:db");
const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
  max: 2,
});
const ORG = "61280000-0000-4000-8000-000000000001";
const CONTATO = "61280000-0000-4000-8000-000000000011";
const CANAL = "61280000-0000-4000-8000-000000000021";
const CONVERSA = "61280000-0000-4000-8000-000000000031";

const alvo = { organizationId: ORG, contactId: CONTATO, conversationId: CONVERSA };

beforeAll(async () => {
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name)
     values ($1, 'fila-retida-6128', 'Org Retida LTDA', 'Org Retida')`,
    [ORG],
  );
  await pool.query(
    `insert into contacts (id, organization_id, name, phone_number)
     values ($1, $2, 'Contato sintético', '+5511999996128')`,
    [CONTATO, ORG],
  );
  await pool.query(
    `insert into channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted, status)
     values ($1, $2, 'fila-retida-6128', '\\x00'::bytea, 'WORKING')`,
    [CANAL, ORG],
  );
  await pool.query(
    `insert into channel_knobs
       (organization_id, channel_session_id, window_start_hour, window_end_hour, timezone, allow_sunday)
     values ($1, $2, 0, 24, 'UTC', true)`,
    [ORG, CANAL],
  );
  await pool.query(
    `insert into conversations (id, organization_id, contact_id, channel_session_id)
     values ($1, $2, $3, $4)`,
    [CONVERSA, ORG, CONTATO, CANAL],
  );
});

beforeEach(async () => {
  await pool.query(`update channel_sessions set status = 'WORKING' where id = $1`, [CANAL]);
  await pool.query(`delete from channel_session_health where organization_id = $1`, [ORG]);
});

afterEach(async () => {
  await pool.query(`delete from job_queue where organization_id = $1`, [ORG]);
});

afterAll(async () => {
  await pool.query(`delete from job_queue where organization_id = $1`, [ORG]);
  await pool.query(`delete from channel_session_health where organization_id = $1`, [ORG]);
  await pool.query(`delete from conversations where organization_id = $1`, [ORG]);
  await pool.query(`delete from channel_knobs where organization_id = $1`, [ORG]);
  await pool.query(`delete from channel_sessions where id = $1`, [CANAL]);
  await pool.query(`delete from contacts where id = $1`, [CONTATO]);
  await pool.query(`delete from organizations where id = $1`, [ORG]);
  await pool.end();
});

/** Job `inbound_turn` da conversa do fixture, no horário pedido (expressão SQL). */
async function jobDaRajada(runAfter: string): Promise<string> {
  const { job } = await enqueueJob(pool, ORG, {
    kind: "inbound_turn",
    leadId: CONTATO,
    payload: { channel_session_id: CANAL, conversation_id: CONVERSA },
  });
  await pool.query(
    `update job_queue set run_after = ${runAfter}, created_at = now() where id = $1`,
    [job.id],
  );
  return job.id;
}

/**
 * Dublê de POOL, não de SQL: deixa o Postgres executar tudo e só se pendura no
 * instante exato do UPDATE da janela para rodar o `enforceHolds` de verdade —
 * é a corrida "a sessão caiu entre a busca e a escrita", que em produção é de
 * milissegundos e aqui é determinística.
 */
function poolQueRetemAntesDaExtensao(disparar: () => Promise<void>): pg.Pool {
  let disparou = false;
  return new Proxy(pool, {
    get(alvo, propriedade, receptor) {
      const valor = Reflect.get(alvo, propriedade, receptor);
      if (propriedade !== "query") return valor;
      return async (sql: string, params?: unknown[]) => {
        if (!disparou && sql.includes("update job_queue set run_after")) {
          disparou = true;
          await disparar();
        }
        return valor.call(alvo, sql, params);
      };
    },
  });
}

describe("fila retida não gira o relógio (#6128)", () => {
  it("retido com horário finito não é vencido, e volta a ser elegível uma vez", async () => {
    const jobId = await jobDaRajada("now() - interval '1 second'");

    // A retenção de verdade: canal FORA, `enforceHolds` grava `held_run_after`
    // (o horário original, já vencido) e põe `run_after = 'infinity'`.
    await pool.query(`update channel_sessions set status = 'FAILED' where id = $1`, [CANAL]);
    expect(await enforceHolds(pool)).toMatchObject({ held: 1, released: 0 });

    // A CORRIDA: o UPDATE da janela da rajada devolve à coluna um horário
    // finito num job que já está retido. Antes do conserto isso acontecia de
    // verdade; agora é a linha danificada que a #6128 tem de sobreviver.
    await pool.query(`update job_queue set run_after = now() - interval '3 seconds' where id = $1`, [
      jobId,
    ]);

    // 1. O relógio não pode contar o retido como vencido.
    await expect(faltaParaOProximoJob(pool)).resolves.toBe(86_400_000);
    // E o claim continua recusando — o job não é trabalho a fazer.
    await expect(claimJobs(pool, { workerId: "retido-6128", maxConcurrency: 4 })).resolves.toEqual([]);

    // 2. O canal volta: a liberação devolve o horário guardado e apaga a marca.
    await pool.query(`update channel_sessions set status = 'WORKING' where id = $1`, [CANAL]);
    expect(await enforceHolds(pool)).toMatchObject({ held: 0, released: 1 });

    // 3. Elegível UMA vez: o relógio acusa o vencido, o claim pega, e o
    // segundo claim já não vê nada.
    await expect(faltaParaOProximoJob(pool)).resolves.toBe(0);
    const primeira = await claimJobs(pool, { workerId: "volta-6128", maxConcurrency: 4 });
    expect(primeira.map((j) => j.id)).toEqual([jobId]);
    await expect(claimJobs(pool, { workerId: "volta-6128", maxConcurrency: 4 })).resolves.toEqual([]);

    const { rows } = await pool.query<{ run_after: string; preso: boolean }>(
      `select run_after::text, payload ? 'held_run_after' as preso from job_queue where id = $1`,
      [jobId],
    );
    expect(rows[0]?.preso, "a liberação tem de apagar a marca").toBe(false);
    expect(rows[0]?.run_after).not.toBe("infinity");
  });

  it("a retenção entre a busca e o UPDATE não devolve horário finito ao retido", async () => {
    // 6 s: dentro da janela deslizante (teto de 45 s) e atrás do alvo de 8 s,
    // que é o que faz a extensão tentar escrever.
    const jobId = await jobDaRajada("now() + interval '6 seconds'");

    const poolDaCorrida = poolQueRetemAntesDaExtensao(async () => {
      await pool.query(`update channel_sessions set status = 'FAILED' where id = $1`, [CANAL]);
      await enforceHolds(pool);
    });

    const decisao = await decidirRajada(poolDaCorrida, alvo, 8_000, Date.now(), undefined, 45_000);

    // A mensagem viaja de carona (nada se perde), mas a janela NÃO foi estendida
    // — e a decisão não pode afirmar que foi.
    expect(decisao).toMatchObject({ tipo: "coalescido", jobId, janelaEstendidaAte: null });

    const { rows } = await pool.query<{ run_after: string; preso: boolean }>(
      `select run_after::text, payload ? 'held_run_after' as preso from job_queue where id = $1`,
      [jobId],
    );
    expect(rows[0]?.preso, "a retenção tem de ter acontecido na corrida").toBe(true);
    expect(rows[0]?.run_after, "job retido não pode ficar com horário finito").toBe("infinity");

    // Canal de volta: o horário que volta é o ORIGINAL (6 s), não o que a
    // extensão tentou escrever (8 s).
    await pool.query(`update channel_sessions set status = 'WORKING' where id = $1`, [CANAL]);
    expect(await enforceHolds(pool)).toMatchObject({ released: 1 });
    const falta = await faltaParaOProximoJob(pool);
    expect(falta).not.toBeNull();
    expect(falta).toBeGreaterThan(0);
    expect(falta).toBeLessThanOrEqual(6_500);
  });
});
