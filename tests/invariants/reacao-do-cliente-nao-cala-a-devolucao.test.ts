/**
 * #6303 — REAÇÃO E AVISO DE SISTEMA NÃO CALAM "DEVOLVER AO AUTOMÁTICO".
 *
 * Com `resume_on_handback` ligada, a devolução decide pela última fala da
 * conversa, em dois lugares: o consumidor de `ai.handoff_resolved`
 * (`ultimaMensagem`, lib/escalacao/retomada-ao-devolver.ts) e o turno de retomada,
 * que confere de novo quando o worker pega o job (`runRetomadaAoDevolver`,
 * lib/agent-engine/agent/followup-turn.ts). Os dois contavam a reação do cliente
 * (`type = 'reaction'`, `direction = 'inbound'`) como a última fala. O conserto usa
 * a régua do rodízio (`TIPOS_QUE_NAO_SAO_FALA`, lib/escalacao/devolucao-ao-rodizio.ts):
 * reação e aviso de sistema não são fala, de nenhum dos lados.
 *
 * Rodam de verdade, contra o Postgres do harness: a devolução
 * (`devolverAtendimentoAoAgente`), o consumidor, a fila e o handler de
 * `followup_turn`. O transporte do consumidor é `tests/pg-como-supabase.ts`, sem
 * PostgREST, e a busca dos agentes é refeita em SQL. Só o núcleo do turno
 * (`runAgentTurn`, que chama o modelo) é dublê: o teste mede se ele é chamado.
 *
 * As linhas de reação são inseridas direto em `messages`, no formato de
 * `gravarReacaoDeMensagem` (lib/channels/reacao.ts), sem passar pelo webhook.
 *
 * A reação da EQUIPE também deixa de contar (era a última linha da tabela da
 * issue, decidida pela mesma régua): o último caso fixa isso.
 */
import pg from "pg";
import type * as InboundTurn from "@/lib/agent-engine/agent/inbound-turn";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { pgComoSupabase } from "../pg-como-supabase";

vi.mock("@/lib/audit", () => ({ audit: vi.fn().mockResolvedValue(undefined) }));

const runAgentTurn = vi.fn(async () => undefined);
vi.mock("@/lib/agent-engine/agent/inbound-turn", async (original) => ({
  ...(await original<typeof InboundTurn>()),
  runAgentTurn,
}));

import { drainTick } from "@/lib/agent-engine/edge/crm/drain";
import { createLogger } from "@/lib/agent-engine/obs/logger";
import { claimJobs } from "@/lib/agent-engine/queue/queue";
import { devolverAtendimentoAoAgente } from "@/lib/escalacao/retomada";
import {
  agendarRetomadaAoDevolver,
  createSupabaseRetomadaAoDevolverDb,
  opcaoDoAgenteDaConversa,
  type DesfechoDaRetomada,
} from "@/lib/escalacao/retomada-ao-devolver";

const ORG = "63030001-0000-4000-8000-000000000001";
const CONTATO = "63030001-0000-4000-8000-000000000002";
const SESSAO = "63030001-0000-4000-8000-000000000003";
const CONVERSA = "63030001-0000-4000-8000-000000000004";
const PESSOA = "63030001-0000-4000-8000-000000000005";
const AGENTE = "63030001-0000-4000-8000-000000000006";
const VERSAO = "63030001-0000-4000-8000-000000000007";

const PULADO = { kind: "pulado", motivo: "ultima_fala_nao_e_da_equipe" };

const pool = new pg.Pool({
  host: "127.0.0.1",
  port: Number(process.env.TEST_DB_PORT ?? 54329),
  user: "postgres",
  password: "postgres",
  database: "postgres",
  max: 4,
});
afterAll(() => pool.end());

/**
 * Uma linha em `messages`, com a hora real do banco: o marcador da pendência é
 * comparado com ela, e uma hora inventada no passado deixaria a reação ANTES do
 * marcador (o caso que este arquivo mede some).
 */
async function linha(o: { direction: "inbound" | "outbound"; via: string; type?: string; body?: string | null }) {
  const id = crypto.randomUUID();
  await pool.query(
    `insert into messages (id, organization_id, conversation_id, channel_session_id, contact_id,
       type, direction, status, body, sent_via)
     values ($1, $2, $3, $4, $5, $6, $7, 'delivered', $8, $9)`,
    [id, ORG, CONVERSA, SESSAO, CONTATO, o.type ?? "text", o.direction, o.body ?? null, o.via],
  );
  return id;
}

const equipeFala = (texto: string) => linha({ direction: "outbound", via: "user", body: texto });
const clienteReage = () => linha({ direction: "inbound", via: "external_device", type: "reaction" });
const equipeReage = () => linha({ direction: "outbound", via: "user", type: "reaction" });

/** O cliente escreve com a conversa assumida: o dreno pula o turno e grava a pendência (#5593). */
async function clienteEscreveNaPausa(texto: string): Promise<string> {
  const id = await linha({ direction: "inbound", via: "external_device", body: texto });
  await pool.query(
    `insert into event_log (organization_id, event_type, entity_kind, entity_id, payload, status)
     values ($1::uuid, 'ai_agent.dispatch_requested', 'message', $2::uuid,
       jsonb_build_object('organization_id', $1::text, 'conversation_id', $3::text, 'contact_id', $4::text,
                          'channel_session_id', $5::text, 'inbound_message_id', $2::text), 'pending')`,
    [ORG, id, CONVERSA, CONTATO, SESSAO],
  );
  await drainTick(
    pool,
    { batchSize: 20, intervalMs: 100, idleIntervalMs: 100, debounceMs: 8_000, reapTimeoutMs: 300_000 },
    createLogger(),
  );
  return id;
}

function assumir() {
  return pool.query(`select id from fn_conversation_assign($1, $2, $3, 'claim')`, [ORG, CONVERSA, PESSOA]);
}

/** "Devolver ao automático" e, em seguida, o consumidor do evento que ele emitiu. */
async function devolver(): Promise<DesfechoDaRetomada> {
  const supabase = pgComoSupabase(pool);
  const devolucao = await devolverAtendimentoAoAgente(
    { supabase, organizationId: ORG, actor: { type: "user", id: PESSOA, role: "manager" }, requestId: "req-6303" },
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

/** O worker pega o turno de retomada e roda o handler de `followup_turn` de verdade. */
async function workerRodaARetomada(): Promise<void> {
  await pool.query(`update job_queue set run_after = now() where organization_id = $1 and status = 'pending'`, [ORG]);
  const [job] = await claimJobs(pool, { workerId: "worker-6303", maxConcurrency: 1 });
  expect(job).toMatchObject({ kind: "followup_turn", payload: expect.objectContaining({ mode: "retomada" }) });
  const { createFollowupTurnHandler } = await import("@/lib/agent-engine/agent/followup-turn");
  await createFollowupTurnHandler({
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    crmCfg: {},
    llmCfg: {},
    knobs: {},
  } as never)(job!, pool, { workerId: "worker-6303" });
}

async function turnos(): Promise<Array<{ kind: string; mensagem: string | null; modo: string | null }>> {
  const { rows } = await pool.query(
    `select kind, payload ->> 'inbound_message_id' as mensagem, payload ->> 'mode' as modo
       from job_queue where organization_id = $1 and status = 'pending' order by created_at`,
    [ORG],
  );
  return rows;
}

beforeAll(async () => {
  await pool.query(`insert into auth.users (id, email) values ($1, 'reacao-6303@invariant.test')`, [PESSOA]);
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name) values ($1, 'reacao-6303', 'Reação', 'Reação')`,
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
     values ($1, $2, 'reacao-6303', '\\x00'::bytea, 'WORKING')`,
    [SESSAO, ORG],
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
  runAgentTurn.mockClear();
  for (const tabela of ["job_queue", "event_log", "messages", "conversations"]) {
    await pool.query(`delete from ${tabela} where organization_id = $1`, [ORG]);
  }
  await pool.query(
    `insert into conversations (id, organization_id, contact_id, channel_session_id, status)
     values ($1, $2, $3, $4, 'open')`,
    [CONVERSA, ORG, CONTATO, SESSAO],
  );
  await assumir();
});

describe("#6303 — a reação do cliente não cala a devolução ao automático", () => {
  it("controle: a equipe manda o orçamento e devolve; o agente continua a conversa", async () => {
    await equipeFala("Segue o orçamento: R$ 4.800 com instalação.");

    expect(await devolver()).toEqual({ kind: "enfileirado" });
    await workerRodaARetomada();
    expect(runAgentTurn).toHaveBeenCalledTimes(1);
  });

  it("a equipe manda o orçamento, o cliente reage 👍, a equipe devolve: o agente continua", async () => {
    await equipeFala("Segue o orçamento: R$ 4.800 com instalação.");
    await clienteReage();

    expect(await devolver()).toEqual({ kind: "enfileirado" });
    await workerRodaARetomada();
    expect(runAgentTurn).toHaveBeenCalledTimes(1);
  });

  it("controle (#5593): o cliente escreve na pausa e a devolução responde à mensagem", async () => {
    const mensagem = await clienteEscreveNaPausa("e o prazo?");

    expect(await devolver()).toEqual({ kind: "enfileirado" });
    expect(await turnos()).toMatchObject([{ kind: "inbound_turn", mensagem }]);
  });

  it("o cliente escreve na pausa e depois reage: a devolução ainda responde à mensagem", async () => {
    const mensagem = await clienteEscreveNaPausa("e o prazo?");
    await clienteReage();
    const { rows } = await pool.query(
      `select (metadata->'inbound_pendente_na_pausa'->>'at')::timestamptz
              < (select max(created_at) from messages where conversation_id = $1) as reacao_depois
         from conversations where id = $1`,
      [CONVERSA],
    );
    expect(rows[0].reacao_depois, "a reação tem de vir depois do marcador, como na vida real").toBe(true);

    expect(await devolver()).toEqual({ kind: "enfileirado" });
    expect(await turnos()).toMatchObject([{ kind: "inbound_turn", mensagem }]);
  });

  it("o cliente escreve depois da equipe e reage: continua sem retomada (o turno dele cuida)", async () => {
    await equipeFala("Segue o orçamento.");
    await linha({ direction: "inbound", via: "external_device", body: "recebi" });
    await clienteReage();

    expect(await devolver()).toEqual(PULADO);
    expect(await turnos()).toEqual([]);
  });

  it("a equipe reage à mensagem pendente: a devolução responde à mensagem, não ao emoji", async () => {
    const mensagem = await clienteEscreveNaPausa("e o prazo?");
    await equipeReage();

    expect(await devolver()).toEqual({ kind: "enfileirado" });
    expect(await turnos()).toMatchObject([{ kind: "inbound_turn", mensagem }]);
  });

  it("a equipe reage a uma fala da IA: a IA não fala de novo", async () => {
    await linha({ direction: "outbound", via: "ai", body: "Recebeu o orçamento?" });
    await equipeReage();

    expect(await devolver()).toEqual(PULADO);
    expect(await turnos()).toEqual([]);
  });

  it("aviso de sistema do aparelho depois da fala da equipe: o agente continua a fala da equipe", async () => {
    await equipeFala("Segue o orçamento.");
    await linha({ direction: "outbound", via: "external_device", type: "system", body: "Mensagens temporárias ativadas" });

    expect(await devolver()).toEqual({ kind: "enfileirado" });
    await workerRodaARetomada();
    expect(runAgentTurn).toHaveBeenCalledTimes(1);
  });

  it("aviso de sistema depois da fala da IA não vira fala da equipe", async () => {
    await linha({ direction: "outbound", via: "ai", body: "Recebeu o orçamento?" });
    await linha({ direction: "outbound", via: "external_device", type: "system", body: "Mensagens temporárias ativadas" });

    expect(await devolver()).toEqual(PULADO);
  });
});
