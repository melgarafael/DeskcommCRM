// @vitest-environment node
/**
 * JUNTAR FICHAS LEVA O TURNO DE FOLLOW-UP (#6044), SEM ABRIR A ORDEM INVERSA DE TRAVAS (#6025).
 *
 * `fn_mesclar_contatos` reponta toda FK para `contacts`, inclusive
 * `job_queue.contact_id`. `fn_followup_generation_write` (BEFORE em `job_queue`)
 * recusava a troca de contato de um job `followup_turn`, em qualquer status, e a
 * fusão inteira caía com 42501. Mesma família da #1862, que liberou só a exclusão.
 *
 * O gatilho passa SÓ a troca que a fusão faz; as outras seguem recusadas. Com a
 * fusão liberada, um passo de follow-up que lê o contato no meio dela pegaria o
 * mutex da ficha absorvida, travaria o job e só depois pediria o da que fica. Uma
 * segunda fusão, que absorve essa ficha, segura o mutex dela e pede o job: 40P01.
 */
import { spawn } from "node:child_process";
import pg from "pg";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { JobRow } from "@/lib/agent-engine/queue/queue";
import { descartarFollowupObsoleto } from "@/lib/atendimento/descartar-followup-obsoleto";
import { StaleServiceBoundaryError } from "@/lib/atendimento/fronteira";
import { readCurrentServiceBoundary, withServiceJob } from "@/lib/atendimento/fronteira-server";

import { lastLine, sql } from "./gov-helpers";

const CONTAINER = process.env.TEST_DB_CONTAINER;
if (!CONTAINER) {
  throw new Error("TEST_DB_CONTAINER not set — run this suite via `pnpm test:db` (scripts/test-db.sh)");
}

const pool = new pg.Pool({
  host: "127.0.0.1",
  port: Number(process.env.TEST_DB_PORT ?? 54329),
  user: "postgres",
  password: "postgres",
  database: "postgres",
  max: 2,
});

const ORG = "f0110000-0000-4000-8000-000000000001";
const GERENTE = "f0110000-0000-4000-8000-000000000002";
const SESSAO = "f0110000-0000-4000-8000-000000000003";
const SAI = "f0110000-2222-4000-8000-000000000001";
const FICA = "f0110000-2222-4000-8000-000000000002";
const TERCEIRA = "f0110000-2222-4000-8000-000000000003";
const CONVERSA = "f0110000-4444-4000-8000-000000000001";
const VERSAO = "f0110000-5555-4000-8000-000000000001";
const FLUXO = "f0110000-5555-4000-8000-000000000002";
const INSCRICAO = "f0110000-5555-4000-8000-000000000003";
const JOB = "f0110000-6666-4000-8000-000000000001";
const WORKER = "worker-followup";
const CLAIM = "2026-01-01T00:00:00Z";

const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Rodada = { saida: string; erro: string; codigo: number | null };

function psql(script: string): Promise<Rodada> {
  return new Promise((resolve) => {
    const p = spawn(
      "docker",
      ["exec", "-i", CONTAINER as string, "psql", "-U", "postgres", "-d", "postgres", "-tA", "-v", "ON_ERROR_STOP=1", "-f", "-"],
      { stdio: ["pipe", "pipe", "pipe"] },
    );
    let saida = "";
    let erro = "";
    p.stdout.on("data", (d: Buffer) => (saida += d.toString()));
    p.stderr.on("data", (d: Buffer) => (erro += d.toString()));
    p.on("close", (codigo) => resolve({ saida, erro, codigo }));
    p.stdin.end(`\\set VERBOSITY verbose\n${script}`);
  });
}

const contatoDoJob = () => lastLine(sql(`select contact_id::text from job_queue where id = '${JOB}'`));

function comJob(kind: string, status: string) {
  sql(`insert into job_queue (id, organization_id, contact_id, kind, status, payload)
       values ('${JOB}', '${ORG}', '${SAI}', '${kind}', '${status}', '{"node_id":"envio"}');`);
}

/** A sessão da rota: usuário logado, papel de gerente. */
const fundirComoGerente = () =>
  psql(
    `begin;\n` +
      `set local role authenticated;\n` +
      `select set_config('request.jwt.claims', '{"sub":"${GERENTE}","role":"authenticated","aal":"aal2"}', true);\n` +
      `select public.fn_mesclar_contatos('${ORG}', '${FICA}', array['${SAI}']::uuid[]) is not null;\n` +
      `commit;`,
  );

beforeEach(() => {
  sql(`
    delete from agent_inbox_items where organization_id = '${ORG}';
    delete from followup_enrollment_events where organization_id = '${ORG}';
    delete from job_queue where organization_id = '${ORG}';
    delete from followup_enrollments where organization_id = '${ORG}';
    delete from conversations where organization_id = '${ORG}';
    delete from contacts where organization_id = '${ORG}';
    insert into auth.users (id, email) values ('${GERENTE}', 'fusao-followup@invariant.test') on conflict do nothing;
    insert into organizations (id, slug, legal_name, display_name)
      values ('${ORG}', 'fusao-followup', 'Fusão LTDA', 'Fusão') on conflict do nothing;
    insert into user_organizations (user_id, organization_id, role, accepted_at)
      values ('${GERENTE}', '${ORG}', 'manager', now()) on conflict do nothing;
    insert into contacts (id, organization_id, name)
      values ('${SAI}', '${ORG}', 'Ficha absorvida'), ('${FICA}', '${ORG}', 'Ficha que fica'),
             ('${TERCEIRA}', '${ORG}', 'Terceira ficha');
  `);
});

afterAll(async () => {
  await pool.end();
});

describe("juntar fichas quando a absorvida já teve turno de follow-up (#6044)", () => {
  it("controle: com um turno de resposta no histórico, a fusão conclui e leva o job", async () => {
    comJob("inbound_turn", "done");
    const r = await fundirComoGerente();
    expect(r.codigo, r.erro).toBe(0);
    expect(contatoDoJob()).toBe(FICA);
  });

  it.each(["done", "failed", "pending", "running"])(
    "⭐ com um turno de follow-up %s, a fusão também conclui e leva o job",
    async (status) => {
      comJob("followup_turn", status);
      const r = await fundirComoGerente();
      expect(r.codigo, r.erro).toBe(0);
      expect(contatoDoJob()).toBe(FICA);
    },
  );

  describe("qualquer outra troca de contato do turno segue recusada", () => {
    const absorver = `update contacts set is_merged_into = '${FICA}', merged_at = now() where id = '${SAI}';`;
    it.each([
      ["sem fusão nenhuma", "", `contact_id = '${FICA}'`],
      ["a ficha foi absorvida, mas o turno vai para uma terceira", absorver, `contact_id = '${TERCEIRA}'`],
      ["a troca da fusão com outro campo junto", absorver, `contact_id = '${FICA}', payload = '{"node_id":"outro"}'`],
      ["a troca da fusão reabrindo o turno", absorver, `contact_id = '${FICA}', status = 'pending'`],
    ])("%s", async (_caso, antes, set) => {
      comJob("followup_turn", "done");
      const r = await psql(`${antes}\nupdate job_queue set ${set} where id = '${JOB}';`);
      expect(r.erro).toMatch(/42501: followup_job_origin_immutable/);
      expect(contatoDoJob()).toBe(SAI);
    });

    it("controle: a mesma escrita, só com a troca da fusão, passa", async () => {
      comJob("followup_turn", "done");
      const r = await psql(`${absorver}\nupdate job_queue set contact_id = '${FICA}' where id = '${JOB}';`);
      expect(r.codigo, r.erro).toBe(0);
      expect(contatoDoJob()).toBe(FICA);
    });
  });

  it("o turno que estava pendente não é enviado depois da fusão: é descartado, com aviso na Central", async () => {
    sql(`
      insert into channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
        select '${SESSAO}', '${ORG}', 'fusao-followup', '\\x00'::bytea
         where not exists (select 1 from channel_sessions where id = '${SESSAO}');
      insert into conversations (id, organization_id, contact_id, channel_session_id, status)
        values ('${CONVERSA}', '${ORG}', '${SAI}', '${SESSAO}', 'open');
    `);
    const fronteira = await readCurrentServiceBoundary(pool, ORG, CONVERSA);
    await pool.query(
      `insert into job_queue (id, organization_id, contact_id, kind, status, payload)
       values ($1, $2, $3, 'followup_turn', 'pending', $4)`,
      [JOB, ORG, SAI, { service_boundary: fronteira }],
    );
    const fusao = await fundirComoGerente();
    expect(fusao.codigo, fusao.erro).toBe(0);

    const { rows } = await pool.query<JobRow>(
      `update job_queue set status = 'running', locked_by = $2, locked_at = clock_timestamp()
        where id = $1 returning *, locked_at::text as claim_acquired_at`,
      [JOB, WORKER],
    );
    const job = rows[0]!;
    expect(job.contact_id).toBe(FICA);
    const enviar = vi.fn(async () => undefined);
    await expect(withServiceJob(pool, job, enviar)).rejects.toBeInstanceOf(StaleServiceBoundaryError);
    expect(enviar).not.toHaveBeenCalled();

    await descartarFollowupObsoleto(pool, job, WORKER);
    expect(lastLine(sql(`select status || '/' || last_error from job_queue where id = '${JOB}'`))).toBe(
      "failed/service_boundary_stale",
    );
    expect(
      lastLine(sql(`select count(*) from agent_inbox_items where organization_id = '${ORG}' and status = 'open'`)),
    ).toBe("1");
  });
});

describe("passo de follow-up no meio da fusão (#6025)", () => {
  function semearPasso(dono: string) {
    sql(`
      insert into followup_flow_versions (id, organization_id, graph)
        values ('${VERSAO}', '${ORG}', '{"nodes":[],"edges":[]}') on conflict do nothing;
      insert into followup_flow_pointers (id, organization_id, name, status, active_version_id)
        values ('${FLUXO}', '${ORG}', 'Fluxo', 'active', '${VERSAO}') on conflict do nothing;
      insert into followup_enrollments
          (id, organization_id, contact_id, pointer_id, version_id, current_node_id, status, steps_taken)
        values ('${INSCRICAO}', '${ORG}', '${dono}', '${FLUXO}', '${VERSAO}', 'envio', 'active', 1);
      insert into followup_enrollment_events (organization_id, enrollment_id, node_id, event_type, idempotency_key)
        values ('${ORG}', '${INSCRICAO}', 'envio', 'turn_enqueued', 'envio:0');
      insert into job_queue (id, organization_id, contact_id, kind, status, locked_by, locked_at, payload)
        values ('${JOB}', '${ORG}', '${dono}', 'followup_turn', 'running', '${WORKER}', '${CLAIM}',
                '{"followup_enrollment_id":"${INSCRICAO}","node_id":"envio","source_step_key":"envio:0"}');
    `);
  }

  /** `primeira` segura o mutex; o passo lê o contato no meio; a segunda fusão absorve a ficha que fica. */
  async function corrida(primeira: string) {
    const revisao = lastLine(sql(`select revision from followup_enrollments where id = '${INSCRICAO}'`));
    const abrindo = psql(`begin;\n${primeira}\nselect pg_sleep(1.5);\ncommit;`);
    await dormir(400);
    const passo = psql(
      `select public.fn_followup_apply_step('${ORG}', '${INSCRICAO}', ${revisao}, '{"steps_taken":2}',\n` +
        `  '{"job_id":"${JOB}","job_claim":{"worker_id":"${WORKER}","acquired_at":"${CLAIM}"},"node_id":"envio",` +
        `"event_type":"action_sent","idempotency_key":"envio:0:sent"}');`,
    );
    await dormir(300);
    // A segunda fusão só ANTECIPA os dois mutexes que ela pega primeiro, na ordem
    // dela, e espera: a função os pega de novo (reentrante) e reponta o job.
    const segunda = psql(
      `begin;\n` +
        `select public.fn_service_lock('${ORG}', '${FICA}');\n` +
        `select public.fn_service_lock('${ORG}', '${TERCEIRA}');\n` +
        `select pg_sleep(0.5);\n` +
        `select public.fn_mesclar_contatos('${ORG}', '${TERCEIRA}', array['${FICA}']::uuid[]) is not null;\n` +
        `commit;`,
    );
    const [ra, rp, rs] = await Promise.all([abrindo, passo, segunda]);
    expect(
      (`${ra.erro}${rp.erro}${rs.erro}`.match(/40P01/g) ?? []).length,
      `40P01 entre o passo e a segunda fusão.\nPasso: ${rp.erro}\nFusão: ${rs.erro}`,
    ).toBe(0);
    expect(ra.codigo, ra.erro).toBe(0);
    expect(rs.codigo, rs.erro).toBe(0);
    expect(contatoDoJob()).toBe(TERCEIRA);
    return rp;
  }

  it("controle: sem fusão no meio, o passo conclui e a fusão seguinte leva o job", async () => {
    semearPasso(FICA);
    const passo = await corrida(`select public.fn_service_lock('${ORG}', '${FICA}');`);
    expect(passo.codigo, passo.erro).toBe(0);
    expect(lastLine(sql(`select steps_taken from followup_enrollments where id = '${INSCRICAO}'`))).toBe("2");
  });

  it("⭐ com a fusão no meio, o passo recusa antes de travar o job e as duas fusões concluem", async () => {
    semearPasso(SAI);
    const passo = await corrida(
      `select public.fn_mesclar_contatos('${ORG}', '${FICA}', array['${SAI}']::uuid[]) is not null;`,
    );
    expect(passo.erro).toMatch(/PT409: followup_job_stale/);
    expect(lastLine(sql(`select steps_taken from followup_enrollments where id = '${INSCRICAO}'`))).toBe("1");
  });
});
