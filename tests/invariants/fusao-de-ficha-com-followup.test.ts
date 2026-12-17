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
const FUNIL = "f0110000-7777-4000-8000-000000000001";
const ETAPA = "f0110000-7777-4000-8000-000000000002";
const NEGOCIO = "f0110000-7777-4000-8000-000000000003";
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
    delete from crm_lead_activities where organization_id = '${ORG}';
    delete from crm_leads where organization_id = '${ORG}';
    delete from crm_stages where organization_id = '${ORG}';
    delete from crm_pipelines where organization_id = '${ORG}';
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

/**
 * ═══ O DESCARTE DO FOLLOW-UP CONTRA A FUSÃO DA MESMA FICHA (#6126) ═══
 *
 * O caminho do descarte NÃO passa por `fn_followup_apply_step`: é o worker que,
 * ao ver a fronteira do atendimento vencida, encerra o job
 * (`descartarFollowupObsoleto`) e escreve o rastro — aviso na Central e linha do
 * tempo na ficha. Até a #6126 ele travava o JOB primeiro (`select … for update`
 * em `job_queue`) e só depois pedia a FICHA, porque é a linha do tempo
 * (`crm_lead_activities.contact_id`, FK para `contacts`) que fecha a transação.
 *
 * A fusão faz o inverso: `fn_mesclar_contatos` segura os CONTATOS e, no
 * repontamento das FKs, pede `job_queue.contact_id`. Sobre a mesma ficha as duas
 * fecham o ciclo AB-BA e o Postgres derruba uma com 40P01. Quem morre escolhe o
 * estrago: a fusão é desfeita inteira (a rota devolve 500 e o operador repete com
 * o acervo pela metade); o descarte commita sem aviso e sem linha do tempo (as
 * duas escritas do rastro rodam em savepoint que engole o erro) e sobra só o
 * `warn` — o silêncio que a #4696 tinha tirado.
 *
 * A sessão da fusão aqui é a SEQUÊNCIA DE TRAVAS dela, não um `select` qualquer:
 * mutex (`fn_service_lock`), contato (`for update`), e só no fim o repontamento
 * do job — a ordem que a cerca de fonte
 * (`tests/unit/fichas-travam-na-mesma-ordem.test.ts`) confere contra o corpo
 * vigente de `fn_mesclar_contatos` no baseline. O `pg_sleep` é a janela em que a
 * outra transação tem de entrar para o ciclo se fechar; sem ele as duas passam
 * uma pela outra e o teste mediria nada.
 *
 * VERMELHO com a ordem antiga do descarte (job → ficha): 40P01 no
 * `update job_queue set contact_id` da fusão, ou no descarte. VERDE com o mutex
 * na frente: o descarte espera o mutex, encontra o job já repontado e trata como
 * lease trocado, sem escrever na lápide.
 */
describe("descarte do follow-up contra a fusão da mesma ficha (#6126)", () => {
  /** Ficha absorvida com conversa, negócio aberto e turno do worker na mão. */
  function semearDescarte() {
    sql(`
      insert into channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
        select '${SESSAO}', '${ORG}', 'fusao-descarte', '\\x00'::bytea
         where not exists (select 1 from channel_sessions where id = '${SESSAO}');
      insert into crm_pipelines (id, organization_id, name, slug)
        select '${FUNIL}', '${ORG}', 'Funil do descarte', 'funil-descarte'
         where not exists (select 1 from crm_pipelines where id = '${FUNIL}');
      insert into crm_stages (id, organization_id, pipeline_id, name, slug, position)
        select '${ETAPA}', '${ORG}', '${FUNIL}', 'Entrada', 'entrada', 1
         where not exists (select 1 from crm_stages where id = '${ETAPA}');
      -- O negócio aberto NÃO é enfeite: sem ele a linha do tempo do descarte cai
      -- no event_log (polimórfico, sem FK) e a transação do descarte nunca toca
      -- a linha de contacts — o ciclo AB-BA não teria por onde fechar.
      insert into crm_leads (id, organization_id, pipeline_id, stage_id, title, contact_id, status)
        values ('${NEGOCIO}', '${ORG}', '${FUNIL}', '${ETAPA}', 'Retorno combinado', '${SAI}', 'open');
      insert into conversations (id, organization_id, contact_id, channel_session_id, status)
        values ('${CONVERSA}', '${ORG}', '${SAI}', '${SESSAO}', 'open');
      insert into job_queue (id, organization_id, contact_id, kind, status, locked_by, locked_at, payload)
        values ('${JOB}', '${ORG}', '${SAI}', 'followup_turn', 'running', '${WORKER}', '${CLAIM}',
                '{"service_boundary":{"conversation_id":"${CONVERSA}"}}');
    `);
  }

  it("⭐ o descarte pega o mutex da ficha antes do job: a fusão concorrente não cai em 40P01", async () => {
    semearDescarte();
    const { rows } = await pool.query<JobRow>(
      `select *, locked_at::text as claim_acquired_at from job_queue where id = $1`,
      [JOB],
    );
    const job = rows[0]!;
    expect(job.contact_id, "o turno começa na ficha que vai ser absorvida").toBe(SAI);

    // A fusão de verdade, com as travas dela já na mão quando a janela abre: o
    // mutex da ficha e a LINHA do contato (é onde a ordem antiga do descarte a
    // encontrava). `fn_mesclar_contatos` reaproveita as duas — advisory e row lock
    // são reentrantes na mesma transação — e o `pg_sleep` segura a sessão antes do
    // repontamento de `job_queue.contact_id`, que é o passo que fecha o ciclo.
    const fusao = psql(
      `begin;\n` +
        `select public.fn_service_lock('${ORG}', '${SAI}');\n` +
        `select 1 from public.contacts where id = '${SAI}' for update;\n` +
        `select pg_sleep(1.5);\n` +
        `select public.fn_mesclar_contatos('${ORG}', '${FICA}', array['${SAI}']::uuid[]) is not null;\n` +
        `commit;`,
    );
    await dormir(400);

    const log = { warn: vi.fn() };
    let erroDoDescarte = "";
    try {
      await descartarFollowupObsoleto(pool, job, WORKER, log);
    } catch (erro) {
      erroDoDescarte = erro instanceof Error ? erro.message : String(erro);
    }
    const r = await fusao;

    expect(
      `${r.erro}${erroDoDescarte}`,
      `40P01 entre o descarte e a fusão da mesma ficha.\nFusão: ${r.erro}\nDescarte: ${erroDoDescarte}`,
    ).not.toMatch(/40P01/);
    expect(r.codigo, r.erro).toBe(0);
    // A fusão commitou antes de o descarte pegar o mutex: o job já é da ficha que
    // ficou. O descarte reconhece a divergência (lease trocado) em vez de gravar o
    // rastro na lápide, e o próximo claim — que relê `job_queue` — conta.
    expect(contatoDoJob()).toBe(FICA);
    expect(log.warn).toHaveBeenCalledWith(
      "followup_stale_discard_ficha_mesclada",
      expect.objectContaining({ job_id: JOB, contact_id: SAI }),
    );
    expect(
      lastLine(sql(`select count(*) from agent_inbox_items where organization_id = '${ORG}'`)),
      "nada é escrito na ficha absorvida",
    ).toBe("0");
  });
});
