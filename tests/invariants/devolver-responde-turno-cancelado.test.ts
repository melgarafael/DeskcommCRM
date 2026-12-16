/**
 * #6249 — A MENSAGEM CUJO TURNO FOI CANCELADO POR "ASSUMIR" É RESPONDIDA NA DEVOLUÇÃO.
 *
 * Rodam de verdade, contra o Postgres do harness: o dreno (`drainTick`), a tomada
 * (`fn_conversation_assign`, que cancela o turno pelo gatilho), a devolução
 * (`devolverAtendimentoAoAgente`) e o consumidor (`agendarRetomadaAoDevolver`). O
 * transporte é `tests/pg-como-supabase.ts`, sem PostgREST. Só a busca dos agentes é
 * refeita em SQL, porque o adaptador não traduz aquele embed; quem decide continua
 * sendo `opcaoDoAgenteDaConversa`.
 *
 * Quem deixa a pendência é o gatilho (migration 9721), só para o turno que ainda
 * estava na fila. O que já rodava segue sem resposta, e o último caso fixa isso.
 *
 * O controle é o caso da #5593 (a mensagem chega com a conversa já assumida): sem
 * ele, um harness que nunca enfileirasse pareceria o defeito.
 */
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { pgComoSupabase } from "../pg-como-supabase";

vi.mock("@/lib/audit", () => ({ audit: vi.fn().mockResolvedValue(undefined) }));

import { drainTick } from "@/lib/agent-engine/edge/crm/drain";
import { anotarUltimaInboundVista } from "@/lib/agent-engine/agent/turno-ja-respondido";
import { createLogger } from "@/lib/agent-engine/obs/logger";
import { claimJobs, failJob, rescheduleJob } from "@/lib/agent-engine/queue/queue";
import { devolverAtendimentoAoAgente } from "@/lib/escalacao/retomada";
import {
  agendarRetomadaAoDevolver,
  createSupabaseRetomadaAoDevolverDb,
  opcaoDoAgenteDaConversa,
  type DesfechoDaRetomada,
} from "@/lib/escalacao/retomada-ao-devolver";

const ORG = "62490001-0000-4000-8000-000000000001";
const CONTATO = "62490001-0000-4000-8000-000000000002";
const SESSAO = "62490001-0000-4000-8000-000000000003";
const CONVERSA = "62490001-0000-4000-8000-000000000004";
const PESSOA = "62490001-0000-4000-8000-000000000005";
const AGENTE = "62490001-0000-4000-8000-000000000006";
const VERSAO = "62490001-0000-4000-8000-000000000007";
const OUTRA_CONVERSA = "62490001-0000-4000-8000-000000000008";
const OUTRA_SESSAO = "62490001-0000-4000-8000-000000000009";

const PULADO = { kind: "pulado", motivo: "ultima_fala_nao_e_da_equipe" };

const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
  max: 4,
});
afterAll(() => pool.end());

/** O cliente escreve: a linha em `messages` e o pedido de turno, como a pós-entrada emite. */
async function clienteEscreve(texto: string, conversa = CONVERSA, sessao = SESSAO): Promise<string> {
  const id = crypto.randomUUID();
  await pool.query(
    `insert into messages (id, organization_id, conversation_id, channel_session_id, contact_id,
       type, direction, status, body, sent_via)
     values ($1, $2, $3, $4, $5, 'text', 'inbound', 'delivered', $6, 'external_device')`,
    [id, ORG, conversa, sessao, CONTATO, texto],
  );
  await pool.query(
    `insert into event_log (organization_id, event_type, entity_kind, entity_id, payload, status)
     values ($1::uuid, 'ai_agent.dispatch_requested', 'message', $2::uuid,
       jsonb_build_object('organization_id', $1::text, 'conversation_id', $3::text, 'contact_id', $4::text,
                          'channel_session_id', $5::text, 'inbound_message_id', $2::text), 'pending')`,
    [ORG, id, conversa, CONTATO, sessao],
  );
  return id;
}

function drenar() {
  return drainTick(
    pool,
    { batchSize: 20, intervalMs: 100, idleIntervalMs: 100, debounceMs: 8_000, reapTimeoutMs: 300_000 },
    createLogger(),
  );
}

function assumir(conversa = CONVERSA) {
  return pool.query(`select id from fn_conversation_assign($1, $2, $3, 'claim')`, [ORG, conversa, PESSOA]);
}

/** O próximo turno sai da fila. */
async function claimar(): Promise<string> {
  await pool.query(`update job_queue set run_after = now() where organization_id = $1 and status = 'pending'`, [ORG]);
  const [job] = await claimJobs(pool, { workerId: "worker-6249", maxConcurrency: 1 });
  return job!.id;
}

/** O turno anota até onde leu a conversa, como no começo de `createInboundTurnHandler`. */
function anotarLeitura(jobId: string): Promise<void> {
  return anotarUltimaInboundVista(pool, { organizationId: ORG, conversationId: CONVERSA, contactId: CONTATO, jobId });
}

async function turnoComecaELe(): Promise<string> {
  const job = await claimar();
  await anotarLeitura(job);
  return job;
}

function registrarPassagem() {
  return pool.query(
    `insert into passagens_de_atendimento (organization_id, contact_id, conversation_id, motor, origem, motivo_codigo, body)
     values ($1, $2, $3, 'engine', 'pedido_explicito', 'requested_human', 'O cliente pediu uma pessoa.')`,
    [ORG, CONTATO, CONVERSA],
  );
}

/** "Devolver ao automático" e, em seguida, o consumidor do evento que ele emitiu. */
async function devolver(): Promise<DesfechoDaRetomada> {
  const supabase = pgComoSupabase(pool);
  const devolucao = await devolverAtendimentoAoAgente(
    { supabase, organizationId: ORG, actor: { type: "user", id: PESSOA, role: "manager" }, requestId: "req-6249" },
    { conversationId: CONVERSA },
  );
  expect(devolucao.ok).toBe(true);
  const { rows } = await pool.query<{ id: string }>(
    `select id from event_log where organization_id = $1 and event_type = 'ai.handoff_resolved'
      order by created_at desc limit 1`,
    [ORG],
  );
  return agendarRetomadaAoDevolver(
    {
      ...createSupabaseRetomadaAoDevolverDb(supabase),
      opcaoDoAgente: async (orgId, channelSessionId, activeAgentId) => {
        const agentes = await pool.query(
          `select a.*, to_jsonb(v) as versao from ai_agents a
             join ai_agent_versions v on v.id = a.published_version_id where a.organization_id = $1`,
          [orgId],
        );
        return opcaoDoAgenteDaConversa(agentes.rows, { channelSessionId, activeAgentId });
      },
    },
    { organizationId: ORG, conversationId: CONVERSA, eventId: rows[0]!.id },
  );
}

async function turnos(): Promise<Array<{ kind: string; status: string; last_error: string | null; mensagem: string }>> {
  const { rows } = await pool.query(
    `select kind, status, last_error, payload ->> 'inbound_message_id' as mensagem
       from job_queue where organization_id = $1 order by created_at`,
    [ORG],
  );
  return rows;
}

const cancelado = (mensagem: string) => ({ status: "failed", last_error: "conversation_command_taken", mensagem });
const naFila = (mensagem: string) => ({ kind: "inbound_turn", status: "pending", mensagem });

beforeAll(async () => {
  await pool.query(`insert into auth.users (id, email) values ($1, 'devolver-6249@invariant.test')`, [PESSOA]);
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name) values ($1, 'devolver-6249', 'Devolver', 'Devolver')`,
    [ORG],
  );
  await pool.query(
    `insert into user_organizations (user_id, organization_id, role, accepted_at) values ($1, $2, 'manager', now())`,
    [PESSOA, ORG],
  );
  await pool.query(`insert into contacts (id, organization_id, display_name) values ($1, $2, 'Cliente fictício')`, [
    CONTATO,
    ORG,
  ]);
  await pool.query(
    `insert into channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted, status)
     values ($1, $3, 'devolver-6249', '\\x00'::bytea, 'WORKING'), ($2, $3, 'devolver-6249-outro', '\\x00'::bytea, 'WORKING')`,
    [SESSAO, OUTRA_SESSAO, ORG],
  );
  await pool.query(
    `insert into ai_agents (id, organization_id, name, system_prompt, kind)
     values ($1, $2, 'Agente', 'você é um atendente', 'mcp_agent')`,
    [AGENTE, ORG],
  );
  await pool.query(
    `insert into ai_agent_versions (id, organization_id, agent_id, version_number, system_prompt, provider, model,
       channel_session_id, status, published_at, trigger_config)
     values ($1, $2, $3, 1, 'você é um atendente', 'anthropic', 'claude-sonnet-4-6', $4, 'published', now(),
       '{"resume_on_handback": true}')`,
    [VERSAO, ORG, AGENTE, SESSAO],
  );
  await pool.query(`update ai_agents set published_version_id = $1 where id = $2`, [VERSAO, AGENTE]);
});

beforeEach(async () => {
  for (const tabela of ["job_queue", "event_log", "passagens_de_atendimento", "messages", "conversations"]) {
    await pool.query(`delete from ${tabela} where organization_id = $1`, [ORG]);
  }
  await pool.query(
    `insert into conversations (id, organization_id, contact_id, channel_session_id, status)
     values ($1, $5, $6, $2, 'open'), ($3, $5, $6, $4, 'open')`,
    [CONVERSA, SESSAO, OUTRA_CONVERSA, OUTRA_SESSAO, ORG, CONTATO],
  );
});

describe("#6249 — devolver ao automático responde à mensagem cujo turno foi cancelado ao assumir", () => {
  it("controle (#5593): a mensagem que chega com a conversa assumida volta para a fila", async () => {
    await assumir();
    const mensagem = await clienteEscreve("e o prazo?");
    await drenar();
    expect(await turnos()).toEqual([]);

    expect(await devolver()).toEqual({ kind: "enfileirado" });
    expect(await turnos()).toMatchObject([naFila(mensagem)]);
  });

  it("turno na fila, a pessoa assume e devolve: nasce um turno novo, e o velho segue cancelado", async () => {
    const mensagem = await clienteEscreve("e o prazo?");
    await drenar();
    expect(await turnos()).toMatchObject([naFila(mensagem)]);
    await assumir();
    expect(await turnos()).toMatchObject([cancelado(mensagem)]);

    expect(await devolver()).toEqual({ kind: "enfileirado" });
    expect(await turnos()).toMatchObject([cancelado(mensagem), naFila(mensagem)]);
  });

  it("a segunda mensagem foi de carona no turno cancelado: o turno volta", async () => {
    const primeira = await clienteEscreve("oi");
    await drenar();
    await clienteEscreve("e o prazo?");
    await drenar();
    await assumir();

    expect(await devolver()).toEqual({ kind: "enfileirado" });
    expect(await turnos()).toMatchObject([cancelado(primeira), naFila(primeira)]);
  });

  it("adiado pela janela de envio depois de já ter rodado: o turno volta", async () => {
    const mensagem = await clienteEscreve("e o prazo?");
    await drenar();
    const job = await turnoComecaELe();
    await rescheduleJob(pool, job, "worker-6249", { delayMs: 9 * 3_600_000, reason: "janela de envio fechada" });
    expect(await turnos()).toMatchObject([naFila(mensagem)]);
    await assumir();

    expect(await devolver()).toEqual({ kind: "enfileirado" });
    expect(await turnos()).toMatchObject([cancelado(mensagem), naFila(mensagem)]);
  });

  it("a mensagem entra depois de a transação de quem assume começar: ainda é pendência", async () => {
    const primeira = await clienteEscreve("oi");
    await drenar();
    const tomada = await pool.connect();
    try {
      await tomada.query("begin");
      await tomada.query("select now()");
      await new Promise((resolver) => setTimeout(resolver, 50));
      await clienteEscreve("e o prazo?");
      await drenar();
      await tomada.query(`select id from fn_conversation_assign($1, $2, $3, 'claim')`, [ORG, CONVERSA, PESSOA]);
      await tomada.query("commit");
    } finally {
      tomada.release();
    }

    expect(await devolver()).toEqual({ kind: "enfileirado" });
    expect((await turnos()).at(-1)).toMatchObject(naFila(primeira));
  });

  it("dois turnos na fila: volta o da mensagem mais nova", async () => {
    await clienteEscreve("oi");
    await drenar();
    // Job adiado pela janela não recebe carona: a mensagem seguinte ganha o próprio.
    await pool.query(
      `update job_queue set contact_id = contact_id, payload = payload || '{"held_run_after": "2026-01-01T00:00:00Z"}'
        where organization_id = $1`,
      [ORG],
    );
    const segunda = await clienteEscreve("e o prazo?");
    await drenar();
    expect(await turnos()).toHaveLength(2);
    await assumir();

    expect(await devolver()).toEqual({ kind: "enfileirado" });
    expect((await turnos()).at(-1)).toMatchObject(naFila(segunda));
  });

  it("a mensagem que CAUSOU a passagem não volta: o turno do lado a leu e passou a conversa", async () => {
    await clienteEscreve("oi");
    await drenar();
    const primeiro = await claimar();
    const segunda = await clienteEscreve("quero falar com uma pessoa");
    await drenar();
    await anotarLeitura(primeiro);
    await registrarPassagem();
    expect((await turnos()).map((t) => t.status)).toEqual(["running", "pending"]);
    await assumir();

    expect(await devolver()).toEqual(PULADO);
    expect((await turnos()).map((t) => t.status)).toEqual(["failed", "failed"]);
    expect((await turnos()).at(-1)).toMatchObject(cancelado(segunda));
  });

  it("um turno leu a mensagem e falhou, sem passagem: ela ainda é pendência", async () => {
    const mensagem = await clienteEscreve("e o prazo?");
    await drenar();
    const job = await turnoComecaELe();
    await failJob(pool, job, "worker-6249", new Error("provedor fora do ar"));
    await assumir();

    expect(await devolver()).toEqual({ kind: "enfileirado" });
    expect((await turnos()).at(-1)).toMatchObject(naFila(mensagem));
  });

  it("passagem depois da mensagem, venha de onde vier: nada é marcado, como antes", async () => {
    // A passagem que o sentimento, o MCP ou uma automação grava não deixa leitura de turno nenhum.
    const mensagem = await clienteEscreve("isso é um absurdo, quero falar com alguém");
    await drenar();
    await registrarPassagem();
    await assumir();

    expect(await devolver()).toEqual(PULADO);
    expect(await turnos()).toMatchObject([cancelado(mensagem)]);
  });

  it("cancelamento antigo não vale para a mensagem nova, mesmo com outra tomada depois dela", async () => {
    await clienteEscreve("oi");
    await drenar();
    await assumir();
    await pool.query(`select id from fn_conversation_assign($1, $2, null, 'release')`, [ORG, CONVERSA]);
    // A mensagem nova teve o turno dela, que terminou sem resposta (opt-out, pergunta já tratada…).
    await clienteEscreve("obrigado");
    await drenar();
    await pool.query(`update job_queue set status = 'done' where organization_id = $1 and status = 'pending'`, [ORG]);
    await assumir();

    expect(await devolver()).toEqual(PULADO);
  });

  it("o turno na fila em OUTRA conversa do mesmo contato não vira pendência desta", async () => {
    // Nesta conversa o cliente falou por último, sem turno na fila (nada a marcar).
    await pool.query(
      `insert into messages (organization_id, conversation_id, channel_session_id, contact_id, type, direction, status, body, sent_via)
       values ($1, $2, $3, $4, 'text', 'inbound', 'delivered', 'obrigado', 'external_device')`,
      [ORG, CONVERSA, SESSAO, CONTATO],
    );
    const noutra = await clienteEscreve("noutro número", OUTRA_CONVERSA, OUTRA_SESSAO);
    await pool.query(`delete from event_log where organization_id = $1`, [ORG]);
    await pool.query(
      `insert into job_queue (organization_id, contact_id, kind, payload)
       values ($1, $2::uuid, 'inbound_turn', jsonb_build_object('conversation_id', $3::text, 'contact_id', $2::text,
         'channel_session_id', $4::text, 'inbound_message_id', $5::text, 'crm_event_id', gen_random_uuid()::text))`,
      [ORG, CONTATO, OUTRA_CONVERSA, OUTRA_SESSAO, noutra],
    );
    await assumir();

    expect(await devolver()).toEqual(PULADO);
    expect(await turnos()).toMatchObject([{ status: "pending", mensagem: noutra }]);
  });

  it("transferir também cancela o turno na fila, e a mensagem volta", async () => {
    const mensagem = await clienteEscreve("e o prazo?");
    await drenar();
    await pool.query(`select id from fn_conversation_assign($1, $2, $3, 'transfer')`, [ORG, CONVERSA, PESSOA]);

    expect(await devolver()).toEqual({ kind: "enfileirado" });
    expect(await turnos()).toMatchObject([cancelado(mensagem), naFila(mensagem)]);
  });

  it("quem transfere é um turno: nada é marcado, nem o que ele não leu", async () => {
    await clienteEscreve("oi");
    await drenar();
    const primeiro = await claimar();
    await anotarLeitura(primeiro);
    // A segunda chega DEPOIS de o turno ler: ele não a viu, e ainda assim nada é marcado.
    const segunda = await clienteEscreve("quero falar com o financeiro");
    await drenar();
    // `crm_assign_conversation` com o job do turno (`p_source_job_id`), antes de qualquer passagem gravada.
    await pool.query(`select id from fn_conversation_assign($1, $2, $3, 'transfer', null, false, $4)`, [
      ORG,
      CONVERSA,
      PESSOA,
      primeiro,
    ]);

    expect(await devolver()).toEqual(PULADO);
    expect((await turnos()).at(-1)).toMatchObject(cancelado(segunda));
  });

  it("passagem ANTERIOR à mensagem não a poupa", async () => {
    await registrarPassagem();
    await new Promise((resolver) => setTimeout(resolver, 20));
    const mensagem = await clienteEscreve("voltei, e o prazo?");
    await drenar();
    const job = await turnoComecaELe();
    await rescheduleJob(pool, job, "worker-6249", { delayMs: 9 * 3_600_000, reason: "janela de envio fechada" });
    await assumir();

    expect(await devolver()).toEqual({ kind: "enfileirado" });
    expect((await turnos()).at(-1)).toMatchObject(naFila(mensagem));
  });

  it("a equipe respondeu depois de assumir: retoma a fala da equipe, não a mensagem", async () => {
    await clienteEscreve("e o prazo?");
    await drenar();
    await assumir();
    await pool.query(
      `insert into messages (organization_id, conversation_id, channel_session_id, contact_id, type, direction, status, body, sent_via)
       values ($1, $2, $3, $4, 'text', 'outbound', 'sent', 'amanhã', 'user')`,
      [ORG, CONVERSA, SESSAO, CONTATO],
    );

    expect(await devolver()).toEqual({ kind: "enfileirado" });
    expect((await turnos()).at(-1)).toMatchObject({ kind: "followup_turn", status: "pending" });
  });

  it("o turno que já RODAVA quando a pessoa assumiu segue sem pendência (decisão à parte)", async () => {
    const mensagem = await clienteEscreve("e o prazo?");
    await drenar();
    await turnoComecaELe();
    await assumir();

    expect(await devolver()).toEqual(PULADO);
    expect(await turnos()).toMatchObject([cancelado(mensagem)]);
  });

  it("o marcador não apaga as outras chaves do metadata", async () => {
    await pool.query(`update conversations set metadata = '{"ai_com_dono": true}' where id = $1`, [CONVERSA]);
    const mensagem = await clienteEscreve("e o prazo?");
    await drenar();
    await assumir();

    const { rows } = await pool.query(`select metadata from conversations where id = $1`, [CONVERSA]);
    expect(rows[0].metadata).toMatchObject({
      ai_com_dono: true,
      inbound_pendente_na_pausa: { inbound_message_id: mensagem },
    });
  });
});
