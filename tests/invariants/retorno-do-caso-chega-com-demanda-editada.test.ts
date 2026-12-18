/**
 * #5336 — O RETORNO DO CASO CHEGA (OU NÃO) COM A DEMANDA EDITADA.
 *
 * ═══ O QUE ESTA PEÇA PROVA, E POR QUE FALTAVA ═══
 *
 * O #6131 fechou o SILÊNCIO do retorno humano descartado (aviso na Central +
 * linha do tempo), mas declarou na primeira linha do próprio PR: "entrega
 * parcial: falta o teste de integração com banco dos critérios 1 a 4 da issue".
 * A prova de banco que existia media o ramo `followup_turn`
 * (`tests/invariants/aviso-do-retorno-descartado.test.ts`), não o
 * `case_reply_turn`: `descartarRespostaDeCasoObsoleta` só aparecia em unidade
 * (`tests/unit/*`), e `tests/invariants/case-reply-turn.test.ts` mede o handler
 * com `runAgentTurn` mockado — sem fronteira nenhuma.
 *
 * Aqui os quatro critérios de aceite da #5336 são medidos no Postgres efêmero do
 * `pnpm test:db`, com os GATILHOS E FUNÇÕES REAIS que decidem o desfecho:
 *
 *   a) `trg_demanda_revision` (baseline.sql:19861) sobe `demandas.revision`
 *      quando a retaguarda edita próximo passo/prazo/estado. A fronteira do caso
 *      compara a demanda por ID (`lib/atendimento/fronteira.ts:111-131`), então
 *      a edição NÃO mata o envio já enfileirado, e o texto chega à conversa do
 *      caso;
 *   b) demanda TROCADA entre a abertura e a resposta (`fn_demanda_encerrar` +
 *      `trg_demanda_abre_no_inbound`, que abrem outra demanda e viram o
 *      `current_demanda_id` da conversa): descarte `service_boundary_stale`, job
 *      em `failed`, UM aviso aberto na Central e UMA linha na linha do tempo do
 *      contato;
 *   c) conversa ENCERRADA entre a abertura e a resposta (`fn_service_status`):
 *      mesmo descarte com aviso — a régua nova não afrouxa o estado terminal;
 *   d) o fechamento do CASO que preenche próximo passo vazio
 *      (`trg_demanda_marca_proximo_passo_com_o_caso`, baseline.sql:45972) sobe a
 *      revisão da MESMA demanda e NÃO descarta o próprio retorno — é o caso que
 *      separa "a demanda foi editada" de "a demanda é outra".
 *
 * A fronteira vem do GATILHO `trg_job_service_boundary` (baseline.sql:19771),
 * que copia `agent_cases.context_snapshot->'service_boundary'` para o payload do
 * job — nenhum teste aqui escreve a fronteira à mão. É por isso que a prova é de
 * banco: um dublê de `readCurrentServiceBoundary` devolveria o que o teste
 * mandasse e mediria a si mesmo.
 *
 * ═══ O QUE NÃO É MEDIDO AQUI (de propósito) ═══
 *
 *   * o envio pelo provedor de WhatsApp é DUBLÊ: o turno grava a linha em
 *     `messages` e nenhuma mensagem sai para número real. A GUARDA do envio
 *     real (`sendTurnMessage`, que confere a fronteira de novo antes do ledger)
 *     é medida à parte em (a) e (d) por `erroDoEnvioReal` — sem ela, a entrada
 *     do worker deixava passar e o envio vetava a mesma demanda editada;
 *   * concorrência de dois workers sobre o mesmo job e o tempo de entrega não
 *     são medidos — o caso mede um worker, um job, uma decisão;
 *   * a tela da Central e o clique do destino não são medidos (o destino é
 *     provado pela referência `ref_kind='conversation'`/`ref_id`).
 */
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// O caminho do turno importa `lib/supabase/admin` transitivamente; aqui o banco
// é o `pg.Pool` do harness, então o cliente administrativo nunca é usado.
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

import { resolveCaseFromHuman } from "@/lib/agent-engine/agent/human-cases";
import { sendTurnMessage } from "@/lib/agent-engine/edge/crm/send-message";
import { completeJob, type JobRow } from "@/lib/agent-engine/queue/queue";
import {
  motivoDoCasoForaDaFronteira,
  parseServiceBoundary,
  type ServiceBoundary,
} from "@/lib/atendimento/fronteira";
import { readCurrentServiceBoundary, withServiceJob } from "@/lib/atendimento/fronteira-server";
import { disporJobAposFalha } from "@/workers/agent-worker/dispor-job-apos-falha";
import {
  GOV_CONTACT_1,
  GOV_CONV_UNASSIGNED,
  GOV_ORG,
  GOV_PIPELINE,
  GOV_SESSION,
  GOV_STAGE,
  seedGov,
} from "./gov-helpers";

const ORG = GOV_ORG;
const CONTACT = GOV_CONTACT_1;
const SESSION = GOV_SESSION;
const CONV = GOV_CONV_UNASSIGNED;

/** Namespace próprio (5336…): nenhum outro invariante escreve nestes ids. */
const OWNER = "53360001-0000-4000-8000-000000000001";
const LEAD = "53360001-0000-4000-8000-000000000002";
const DEMANDA = "53360001-0000-4000-8000-000000000003";
const CASO = "53360001-0000-4000-8000-000000000004";

const WORKER = "worker-caso-5336";

const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
  max: 4,
});
afterAll(() => pool.end());

/** O logger do worker não interessa: o desfecho medido é o que está no banco. */
const logMudo = { warn: () => {} };

const TEXTO_DA_RESPOSTA = "Segue o orçamento revisado, como combinamos.";

async function contar(consulta: string, params: unknown[] = []): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(consulta, params);
  return Number(rows[0]!.n);
}

async function texto(consulta: string, params: unknown[] = []): Promise<string | null> {
  const { rows } = await pool.query<Record<string, string | null>>(consulta, params);
  const linha = rows[0];
  // Uma coluna só por chamada (o `as v` do SELECT é ruído de leitura): o valor
  // é o primeiro campo da linha, e `null` significa "coluna nula ou sem linha".
  return linha ? (Object.values(linha)[0] ?? null) : null;
}

async function desfechoDoJob(
  jobId: string,
): Promise<{ status: string; last_error: string | null; locked_by: string | null }> {
  const { rows } = await pool.query<{
    status: string;
    last_error: string | null;
    locked_by: string | null;
  }>("select status, last_error, locked_by from job_queue where id = $1", [jobId]);
  return rows[0]!;
}

/**
 * Abre o atendimento do jeito que o produto abre: demanda → conversa aponta para
 * a demanda → caso (o gatilho `trg_case_service_boundary` fotografa a fronteira)
 * → job `case_reply_turn` SÓ com `case_id` (o gatilho `trg_job_service_boundary`
 * copia a fronteira do caso). Nenhuma fronteira é escrita à mão.
 */
async function abrirCasoComDemanda(opcoes: { proximoPasso: string | null }): Promise<JobRow> {
  await pool.query(
    `insert into demandas (id, organization_id, contact_id, lead_id, assunto, estado, dono_kind, proximo_passo)
     values ($1, $2, $3, $4, 'Orçamento do inverno', 'em_atendimento', 'ia', $5)`,
    [DEMANDA, ORG, CONTACT, LEAD, opcoes.proximoPasso],
  );
  await pool.query(
    `update conversations set current_demanda_id = $1 where id = $2 and organization_id = $3`,
    [DEMANDA, CONV, ORG],
  );
  await pool.query(
    `insert into agent_cases (id, organization_id, conversation_id, title, summary, blocker, status)
     values ($1, $2, $3, 'Orçamento do inverno', 'cliente pediu revisão do valor',
             'valor acima do combinado', 'awaiting_human')`,
    [CASO, ORG, CONV],
  );
  // O vínculo demanda↔caso é escrita de coluna comum (não muda a revisão): é ele
  // que faz o fechamento do caso preencher o próximo passo da demanda (0505).
  await pool.query("update demandas set agent_case_id = $1 where id = $2", [CASO, DEMANDA]);

  const { rows } = await pool.query<JobRow>(
    `insert into job_queue (organization_id, contact_id, kind, status, payload, locked_by, locked_at)
     values ($1, $2, 'case_reply_turn', 'running',
             jsonb_build_object('case_id', $3::text, 'action', 'resolved', 'body', $4::text),
             $5, now())
     returning *, locked_at::text as claim_acquired_at`,
    [ORG, CONTACT, CASO, TEXTO_DA_RESPOSTA, WORKER],
  );
  return rows[0]!;
}

/**
 * O MESMO caminho do worker para o `case_reply_turn`: a fronteira é conferida
 * por `withServiceJob` (regra `caso`, gatilhos reais), o texto sai — aqui só a
 * LINHA em `messages`, porque o provedor é dublê — e o job fecha. Se a fronteira
 * veta, o `disporJobAposFalha` REAL do catch decide o descarte, o aviso e a nota
 * do caso.
 */
async function rodarTurnoDoCaso(job: JobRow): Promise<{ entregue: boolean }> {
  try {
    await withServiceJob(pool, job, async () => {
      await pool.query(
        `insert into messages
           (organization_id, conversation_id, channel_session_id, contact_id, type, direction, status, sent_via, body)
         values ($1, $2, $3, $4, 'text', 'outbound', 'sent', 'ai', $5)`,
        [ORG, CONV, SESSION, CONTACT, TEXTO_DA_RESPOSTA],
      );
    });
    await completeJob(pool, job.id, WORKER, undefined, job.claim_acquired_at);
    return { entregue: true };
  } catch (erro) {
    await disporJobAposFalha(pool, job, WORKER, erro, true, logMudo);
    return { entregue: false };
  }
}

/**
 * Chama o envio REAL do turno (`sendTurnMessage`) com o claim do job. Sem o
 * handler HTTP do app no harness, o caminho que passa por todas as guardas
 * termina em `CrmTransportError: handler de envio indisponível`; um veto da
 * fronteira termina antes, em `StaleServiceBoundaryError`. O texto do erro é o
 * desfecho medido.
 */
async function erroDoEnvioReal(job: JobRow): Promise<string> {
  try {
    await sendTurnMessage(pool, {} as never, {
      tenantId: ORG,
      leadId: CONTACT,
      jobId: job.id,
      jobClaim: { worker_id: WORKER, acquired_at: job.claim_acquired_at! },
      seq: 1,
      conversationId: CONV,
      body: TEXTO_DA_RESPOSTA,
    } as never);
    return "sem erro";
  } catch (erro) {
    return erro instanceof Error ? `${erro.name}: ${erro.message}` : String(erro);
  }
}

const PASSOU_DA_GUARDA = /^CrmTransportError: handler de envio indisponível/;

/** Respostas de saída que chegaram à conversa do caso. */
function respostasNaConversa(): Promise<number> {
  return contar(
    `select count(*)::int as n from messages
      where organization_id = $1 and conversation_id = $2 and direction = 'outbound' and body = $3`,
    [ORG, CONV, TEXTO_DA_RESPOSTA],
  );
}

function avisosAbertosNaCentral(): Promise<number> {
  return contar(
    `select count(*)::int as n from agent_inbox_items
      where organization_id = $1 and kind = 'followup_descartado' and status = 'open'
        and ref_kind = 'conversation' and ref_id = $2`,
    [ORG, CONV],
  );
}

function linhasNaFichaDoContato(): Promise<number> {
  return contar(
    `select count(*)::int as n from crm_lead_activities
      where organization_id = $1 and contact_id = $2 and lead_id = $3 and type = 'resposta_descartada'`,
    [ORG, CONTACT, LEAD],
  );
}

function notasDoCasoSobreOEnvio(): Promise<number> {
  return contar(
    `select count(*)::int as n from agent_case_events
      where organization_id = $1 and case_id = $2 and kind = 'agent_noted'
        and actor_kind = 'system' and body like 'Retorno ao cliente NÃO enviado%'`,
    [ORG, CASO],
  );
}

beforeAll(async () => {
  seedGov();
  await pool.query(`insert into auth.users (id, email) values ($1, 'caso-5336@invariant.test')
                      on conflict do nothing`, [OWNER]);
  await pool.query(
    `insert into crm_leads (id, organization_id, pipeline_id, stage_id, contact_id, title, status)
     values ($1, $2, $3, $4, $5, 'Orçamento do inverno', 'open') on conflict do nothing`,
    [LEAD, ORG, GOV_PIPELINE, GOV_STAGE, CONTACT],
  );
});

beforeEach(async () => {
  // Ordem das FKs: conversa não pode apontar para a demanda que vai sair.
  await pool.query(
    `update conversations set status = 'open' where id = $1 and organization_id = $2`,
    [CONV, ORG],
  );
  // `service_revision` é zerado à mão porque `trg_service_stamp_status` só mexe
  // nele na transição de status — fazer as duas coisas num UPDATE só deixaria o
  // gatilho somar por cima do valor do teste.
  await pool.query(
    `update conversations set service_revision = 1, current_demanda_id = null,
        service_closed_at = null, service_started_at = null,
        assigned_to_user_id = null, assignee_kind = null, bot_silenced_until = null,
        last_handoff_at = null
      where id = $1 and organization_id = $2`,
    [CONV, ORG],
  );
  await pool.query("delete from messages where organization_id = $1", [ORG]);
  await pool.query("delete from demanda_conversas where organization_id = $1", [ORG]);
  await pool.query("delete from agent_case_events where organization_id = $1", [ORG]);
  await pool.query("delete from job_queue where organization_id = $1", [ORG]);
  await pool.query("delete from agent_inbox_items where organization_id = $1", [ORG]);
  await pool.query("delete from crm_lead_activities where organization_id = $1", [ORG]);
  await pool.query("delete from agent_cases where organization_id = $1", [ORG]);
  await pool.query("delete from demandas where organization_id = $1", [ORG]);
});

describe("#5336 — o retorno humano com a demanda editada depois da abertura do caso", () => {
  it("(a) demanda editada antes do envio: a fronteira não lança e o retorno chega à conversa do caso", async () => {
    const job = await abrirCasoComDemanda({ proximoPasso: "Aguardar retorno do cliente" });
    const fronteiraDoJob = parseServiceBoundary(job.payload.service_boundary);
    expect(fronteiraDoJob).not.toBeNull();
    const revisaoNaEmissao = Number((fronteiraDoJob as ServiceBoundary).demanda_revision);

    // A retaguarda edita a MESMA demanda antes de o turno rodar.
    await pool.query(
      `update demandas set proximo_passo = 'Enviar orçamento revisado'
        where id = $1 and organization_id = $2`,
      [DEMANDA, ORG],
    );

    // A guarda do envio real confere a fronteira pela MESMA régua da entrada:
    // a demanda editada não pode ser vetada aqui depois de liberada lá.
    expect(await erroDoEnvioReal(job)).toMatch(PASSOU_DA_GUARDA);

    // O turno roda ANTES das asserções de leitura: se a régua estiver errada, o
    // caminho REAL do worker decide o descarte, e é o job descartado que aparece
    // no alto do vermelho (não uma asserção de conveniência).
    const turno = await rodarTurnoDoCaso(job);
    expect(await desfechoDoJob(job.id)).toEqual({ status: "done", last_error: null, locked_by: null });
    expect(turno).toEqual({ entregue: true });
    // A resposta chegou à conversa DA QUAL o caso veio.
    expect(await respostasNaConversa()).toBe(1);
    expect(await contar("select count(*)::int as n from agent_inbox_items where organization_id = $1", [ORG])).toBe(0);
    expect(await linhasNaFichaDoContato()).toBe(0);

    const agora = await readCurrentServiceBoundary(pool, ORG, CONV);
    // Números do que mudou: mesma demanda, revisão maior.
    expect(agora!.demanda_id).toBe(DEMANDA);
    expect(Number(agora!.demanda_revision)).toBe(revisaoNaEmissao + 1);
    expect(motivoDoCasoForaDaFronteira(fronteiraDoJob, agora)).toBeNull();
  });

  it("(b) demanda trocada entre a abertura e a resposta: descarte com aviso na Central e na ficha", async () => {
    const job = await abrirCasoComDemanda({ proximoPasso: "Aguardar retorno do cliente" });
    const fronteiraDoJob = parseServiceBoundary(job.payload.service_boundary);
    expect(fronteiraDoJob).not.toBeNull();

    // O humano conclui a demanda do caso e o cliente volta a escrever: a função
    // real encerra a primeira, o gatilho do inbound abre OUTRA e vira o
    // `current_demanda_id` da conversa — o atendimento deixou de ser o do caso.
    await pool.query("select fn_demanda_encerrar($1, $2, $3, 'resolvida', null::uuid)", [ORG, DEMANDA, 1]);
    await pool.query(
      `insert into messages
         (organization_id, conversation_id, channel_session_id, contact_id, type, direction, status, body, sent_at)
       values ($1, $2, $3, $4, 'text', 'inbound', 'received', 'na verdade preciso de outra coisa', now())`,
      [ORG, CONV, SESSION, CONTACT],
    );

    const agora = await readCurrentServiceBoundary(pool, ORG, CONV);
    expect(agora!.demanda_id).not.toBe(DEMANDA);
    expect(motivoDoCasoForaDaFronteira(fronteiraDoJob, agora)).not.toBeNull();

    const turno = await rodarTurnoDoCaso(job);
    expect(turno).toEqual({ entregue: false });
    expect(await desfechoDoJob(job.id)).toEqual({
      status: "failed",
      last_error: "service_boundary_stale",
      locked_by: null,
    });
    // Nada foi enviado ao cliente...
    expect(await respostasNaConversa()).toBe(0);
    // ...mas o descarte deixou de ser silencioso: UM aviso na Central...
    expect(await avisosAbertosNaCentral()).toBe(1);
    const corpo = await texto(
      `select body as v from agent_inbox_items where organization_id = $1 and kind = 'followup_descartado'`,
      [ORG],
    );
    expect(corpo).toContain("A demanda mudou depois que a resposta foi escrita");
    expect(corpo!.toLowerCase()).not.toContain("service_boundary_stale");
    // ...UMA linha na linha do tempo do contato...
    expect(await linhasNaFichaDoContato()).toBe(1);
    // ...e a nota na ficha do caso, que é a superfície que o atendente lê.
    expect(await notasDoCasoSobreOEnvio()).toBe(1);
  });

  it("(c) conversa encerrada entre a abertura e a resposta: mesmo descarte com aviso", async () => {
    const job = await abrirCasoComDemanda({ proximoPasso: "Aguardar retorno do cliente" });
    const fronteiraDoJob = parseServiceBoundary(job.payload.service_boundary);
    expect(fronteiraDoJob).not.toBeNull();

    // A conversa vai a estado terminal pelo comando real do produto.
    await pool.query("select fn_service_status($1, $2, 'closed', null)", [ORG, CONV]);

    const agora = await readCurrentServiceBoundary(pool, ORG, CONV);
    expect(agora!.status).toBe("closed");
    expect(motivoDoCasoForaDaFronteira(fronteiraDoJob, agora)).toBe("atendimento_encerrado");

    const turno = await rodarTurnoDoCaso(job);
    expect(turno).toEqual({ entregue: false });
    expect(await desfechoDoJob(job.id)).toEqual({
      status: "failed",
      last_error: "service_boundary_stale",
      locked_by: null,
    });
    expect(await respostasNaConversa()).toBe(0);
    expect(await avisosAbertosNaCentral()).toBe(1);
    expect(await linhasNaFichaDoContato()).toBe(1);
    expect(await notasDoCasoSobreOEnvio()).toBe(1);
  });

  it("(d) fechar o caso que preenche próximo passo vazio NÃO descarta o próprio retorno", async () => {
    // Próximo passo VAZIO na abertura: é o buraco que o fechamento do caso
    // preenche pelo gatilho da 0505 — o caso que mais se parece com "edição".
    const job = await abrirCasoComDemanda({ proximoPasso: null });
    const fronteiraDoJob = parseServiceBoundary(job.payload.service_boundary);
    expect(fronteiraDoJob).not.toBeNull();
    expect(Number((fronteiraDoJob as ServiceBoundary).demanda_revision)).toBe(1);
    expect(
      await texto("select proximo_passo as v from demandas where id = $1 and organization_id = $2", [DEMANDA, ORG]),
    ).toBeNull();

    // O caminho da rota: uma pessoa conclui o caso.
    const resolvido = await resolveCaseFromHuman(pool, ORG, CASO, OWNER, "orçamento aprovado");
    expect(resolvido).toBe(true);

    const agora = await readCurrentServiceBoundary(pool, ORG, CONV);
    expect(agora!.demanda_id).toBe(DEMANDA);
    // O fechamento do caso MEXEU na demanda (preencheu o próximo passo e subiu a
    // revisão) — e nem por isso o retorno é descartado.
    expect(
      await texto("select proximo_passo as v from demandas where id = $1 and organization_id = $2", [DEMANDA, ORG]),
    ).not.toBeNull();
    expect(Number(agora!.demanda_revision)).toBe(2);
    expect(motivoDoCasoForaDaFronteira(fronteiraDoJob, agora)).toBeNull();
    expect(await erroDoEnvioReal(job)).toMatch(PASSOU_DA_GUARDA);

    const turno = await rodarTurnoDoCaso(job);
    expect(turno).toEqual({ entregue: true });
    expect(await desfechoDoJob(job.id)).toEqual({ status: "done", last_error: null, locked_by: null });
    expect(await respostasNaConversa()).toBe(1);
    expect(await contar("select count(*)::int as n from agent_inbox_items where organization_id = $1", [ORG])).toBe(0);
    expect(await linhasNaFichaDoContato()).toBe(0);
  });
});
