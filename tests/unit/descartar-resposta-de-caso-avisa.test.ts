/**
 * #5336 — A RESPOSTA QUE A PESSOA ESCREVEU NÃO SOME MAIS EM SILÊNCIO.
 *
 * O caso real: a demanda muda entre a escrita e o envio, a fronteira lança
 * `service_boundary_stale` e o `case_reply_turn` é descartado (o descarte está
 * certo — o texto não pode sair em nome de um atendimento que já não é aquele).
 * O defeito era o SILÊNCIO: a tela aceitava a resposta e nada contava a quem
 * escreveu. ✓
 *
 * Este arquivo mede a fição do worker sem banco: o descarte REAL
 * (`descartarRespostaDeCasoObsoleta`) rodando sobre uma transação de mentira que
 * guarda o que o Postgres guardaria — o lease do job, os avisos abertos e a
 * linha do tempo. O que se cobra:
 *
 *   1. o aviso nasce UMA vez, com o texto de quem usa (o que aconteceu + onde
 *      reconferir) e SEM código de erro na cara do usuário;
 *   2. o mesmo descarte reprocessado não abre segundo aviso;
 *   3. o desfecho técnico do job não muda por causa do aviso: `failed` com
 *      `service_boundary_stale`, o mesmo motivo de antes;
 *   4. controle: sem mudança de fronteira, nenhum aviso — erro de outra
 *      natureza encerra o job pelo caminho de sempre, e o turno que conclui não
 *      passa pelo descarte.
 *
 * A régua da fronteira NÃO é medida aqui: ela não muda (#5399 já a restringiu ao
 * `case_reply_turn`), e este conserto é só o aviso. Nada é reenviado.
 */
import { beforeEach, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import type { JobRow } from "@/lib/agent-engine/queue/queue";
import { StaleServiceBoundaryError } from "@/lib/atendimento/fronteira";

const mocks = vi.hoisted(() => ({ atividade: vi.fn(), nota: vi.fn() }));
// A linha do tempo do NEGÓCIO tem o próprio teste; aqui ela é o espião de que o
// descarte a chamou com o vocabulário certo, em vez de um INSERT simulado.
vi.mock("@/lib/leads/agent-activity", () => ({ emitAgentActivityForContact: mocks.atividade }));
vi.mock("@/lib/agent-engine/agent/human-cases", () => ({ registrarRetornoNaoEnviado: mocks.nota }));

import { disporJobAposFalha } from "@/workers/agent-worker/dispor-job-apos-falha";
import { createCaseReplyTurnHandler } from "@/lib/agent-engine/agent/case-reply-turn";

vi.mock("@/lib/agent-engine/agent/inbound-turn", () => ({
  // O controle "sem mudança de revisão": o turno conclui e nada é descartado.
  runAgentTurn: async () => {},
  // Não chamado neste teste (só o usaria a abertura do turno), mas o handler
  // importa o símbolo — o módulo falso precisa entregá-lo.
  ritualBlocks: () => [],
}));

const ORG = "org-5336";
const CASE_ID = "44444444-4444-4444-8444-444444444444";
const CONVERSA = "conversa-5336";
const CONTATO = "contato-5336";

interface AvisoGravado {
  kind: string;
  refKind: string | null;
  refId: string | null;
  status: "open" | "resolved";
  title: string;
  body: string;
}

interface Chamada {
  sql: string;
  params?: unknown[];
}

/**
 * A transação de mentira, com as TRÊS regras do Postgres que importam aqui:
 * `for update` só acha job `running` deste lease, o `update ... returning *` do
 * `cancelJob` encerra o job (e a segunda passada não acha mais nada), e o
 * `insert ... where not exists` de `insertInboxItem(dedupe: 'kind_e_ref')`
 * recusa um segundo aviso aberto para o mesmo (kind, conversa).
 */
function bancoFalso(conversaDoCaso: string | null = CONVERSA, locale: string | null = null) {
  const jobs = new Map<string, { status: string; last_error: string | null }>();
  const avisos: AvisoGravado[] = [];
  const chamadas: Chamada[] = [];

  const client = {
    query: vi.fn(async (sql: string, params?: unknown[]) => {
      chamadas.push({ sql, params });
      if (sql.includes("from organizations where id")) {
        // `fatosDaOrganizacao`: fuso e idioma, lidos antes da transação.
        return { rows: [{ timezone: "America/Sao_Paulo", locale }] };
      }
      if (sql.includes("for update")) {
        const [, id] = params as [string, string];
        const job = jobs.get(id);
        return { rows: job?.status === "running" ? [{ id }] : [] };
      }
      if (sql.includes("update job_queue")) {
        const [id, , reason] = params as [string, string, string];
        const job = jobs.get(id);
        if (!job || job.status !== "running") return { rows: [] };
        job.status = "failed";
        job.last_error = reason;
        return { rows: [{ id, status: "failed", last_error: reason }] };
      }
      if (sql.includes("from agent_cases ac")) {
        // A leitura do HANDLER (resolveCaseConversation): status pós-transição,
        // conversa e número — o caso que segue normalmente.
        return {
          rows: conversaDoCaso
            ? [{ status: "resolved", conversation_id: conversaDoCaso, channel_session_id: "sessao-5336" }]
            : [],
        };
      }
      if (sql.includes("from agent_cases")) {
        // A leitura do aviso: só o destino clicável.
        return { rows: conversaDoCaso ? [{ conversation_id: conversaDoCaso }] : [] };
      }
      if (sql.includes("from contacts c")) {
        return {
          rows: [
            {
              name: null,
              display_name: "Marina Prado",
              phone_number: null,
              timezone: "America/Sao_Paulo",
              negocio: "Reforma da cozinha",
            },
          ],
        };
      }
      if (sql.includes("insert into agent_inbox_items")) {
        const [, kind, , title, body, refKind, refId] = params as [
          string,
          string,
          string,
          string,
          string,
          string,
          string,
        ];
        // As duas chaves de dedup do `insertInboxItem` ($8 = ref, $9 = título).
        const [porRef, porTitulo] = (params as unknown[]).slice(7) as [boolean, boolean];
        const jaAberto =
          sql.includes("where not exists") &&
          avisos.some(
            (a) =>
              a.kind === kind &&
              a.status === "open" &&
              (!porRef || (a.refKind === refKind && a.refId === refId)) &&
              (!porTitulo || a.title === title),
          );
        if (jaAberto) return { rows: [] };
        const linha: AvisoGravado = { kind, refKind, refId, status: "open", title, body };
        avisos.push(linha);
        return { rows: [{ id: `aviso-${avisos.length}`, ...linha }] };
      }
      return { rows: [], rowCount: 1 };
    }),
    release: vi.fn(),
  };

  const pool = {
    connect: async () => client,
    query: client.query,
  } as unknown as Pool;

  return { pool, client, jobs, avisos, chamadas };
}

function jobDoCaso(id = "job-5336"): JobRow {
  return {
    id,
    organization_id: ORG,
    contact_id: CONTATO,
    kind: "case_reply_turn",
    run_after: null,
    status: "running",
    payload: {
      case_id: CASE_ID,
      action: "resolved",
      body: "Orçamento enviado por e-mail",
      // A fronteira do caso guarda a revisão da demanda na ABERTURA do caso; é
      // ela que fica velha quando a demanda muda antes do envio.
      service_boundary: { organization_id: ORG, contact_id: CONTATO, conversation_id: CONVERSA },
    },
    locked_by: "worker",
    claim_acquired_at: "2026-12-10T12:00:00.123456Z",
  } as unknown as JobRow;
}

const log = { warn: vi.fn() };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.atividade.mockResolvedValue({ routed: true, leadId: "negocio" });
});

it("demanda alterada no meio: UM aviso, com o texto de quem escreveu, e o job segue failed com o mesmo motivo", async () => {
  const banco = bancoFalso();
  banco.jobs.set("job-5336", { status: "running", last_error: null });

  await disporJobAposFalha(banco.pool, jobDoCaso(), "worker", new StaleServiceBoundaryError(), true, log);

  // 1. DESFECHO TÉCNICO INTEIRO: o job é encerrado como `failed`, com o motivo
  // de antes, pelo lease original. O aviso não muda isso.
  expect(banco.jobs.get("job-5336")).toEqual({ status: "failed", last_error: "service_boundary_stale" });
  const update = banco.chamadas.filter((c) => c.sql.includes("update job_queue"));
  expect(update).toHaveLength(1);
  expect(String(update[0]!.params?.[2])).toBe("service_boundary_stale");
  expect(update[0]!.params?.[1]).toBe("worker");

  // 2. O AVISO, e só um, apontando para a CONVERSA (é o destino clicável).
  const inserts = banco.chamadas.filter((c) => c.sql.includes("insert into agent_inbox_items"));
  expect(inserts).toHaveLength(1);
  expect(banco.avisos).toHaveLength(1);
  const aviso = banco.avisos[0]!;
  expect(aviso.kind).toBe("followup_descartado");
  expect(aviso.refKind).toBe("conversation");
  expect(aviso.refId).toBe(CONVERSA);

  // 3. O TEXTO é o de quem usa: o que aconteceu, quando, e onde reconferir.
  expect(aviso.title).toBe("A resposta para Marina Prado não foi enviada");
  expect(aviso.body).toContain("A demanda mudou depois que a resposta foi escrita");
  // A Central é vista pela equipe inteira e o aviso não registra quem escreveu.
  expect(`${aviso.title} ${aviso.body}`.toLowerCase()).not.toMatch(/\bvocê\b/);
  expect(aviso.body).toContain("a mensagem não foi enviada");
  expect(aviso.body).toContain("Reforma da cozinha");
  expect(aviso.body).toContain("Abra a conversa para reconferir");
  for (const jargao of ["service_boundary_stale", "boundary", "stale", "job", "failed", "case_reply_turn"]) {
    expect(
      `${aviso.title} ${aviso.body}`.toLowerCase(),
      `o aviso vazou o código/tema "${jargao}" para quem usa`,
    ).not.toContain(jargao);
  }

  // 4. A ficha do contato ganha a linha do tempo com o mesmo cuidado de texto.
  expect(mocks.atividade).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      organizationId: ORG,
      contactId: CONTATO,
      type: "resposta_descartada",
      sourceId: "job-5336",
      reason: expect.stringContaining("A resposta escrita não foi enviada"),
    }),
  );
  const linha = mocks.atividade.mock.calls[0]![0] as { reason: string; payload: Record<string, unknown> };
  expect(linha.reason.toLowerCase()).not.toContain("service_boundary_stale");
  // O código do erro fica no PAYLOAD, para quem investiga — nunca no texto.
  expect(linha.payload).toMatchObject({ motivo_codigo: "service_boundary_stale", job_id: "job-5336" });

  // O mesmo fato também fica na timeline do CASO (porta que já existia).
  expect(mocks.nota).toHaveBeenCalledWith(banco.pool, ORG, CASE_ID, expect.stringContaining("atendimento mudou"));
});

it("o MESMO descarte reprocessado não abre segundo aviso", async () => {
  const banco = bancoFalso();
  banco.jobs.set("job-5336", { status: "running", last_error: null });

  await disporJobAposFalha(banco.pool, jobDoCaso(), "worker", new StaleServiceBoundaryError(), true, log);
  // A fila reentrega o job (lease novo, mesmo id, mesma conversa) e o worker
  // tenta descartar de novo — o job já não está `running`.
  await disporJobAposFalha(banco.pool, jobDoCaso(), "worker", new StaleServiceBoundaryError(), true, log);

  expect(banco.avisos).toHaveLength(1);
  expect(mocks.atividade).toHaveBeenCalledTimes(1);

  // E um descarte NOVO (outro job, mesma conversa) também não duplica: o
  // gravador pede o dedup por (kind, conversa) e o banco recusa o segundo.
  banco.jobs.set("job-5337", { status: "running", last_error: null });
  await disporJobAposFalha(banco.pool, jobDoCaso("job-5337"), "worker", new StaleServiceBoundaryError(), true, log);
  expect(banco.avisos).toHaveLength(1);
  // Duas tentativas de insert (a primeira cria, a segunda é recusada pelo dedup
  // do banco); uma única linha aberta.
  expect(banco.chamadas.filter((c) => c.sql.includes("insert into agent_inbox_items"))).toHaveLength(2);
});

it("controle: sem mudança de fronteira nada é avisado — outro erro encerra o job pelo caminho de sempre", async () => {
  const banco = bancoFalso();
  banco.jobs.set("job-5336", { status: "running", last_error: null });

  await disporJobAposFalha(banco.pool, jobDoCaso(), "worker", new Error("provider fora do ar"), true, log);

  expect(banco.jobs.get("job-5336")).toEqual({ status: "failed", last_error: "provider fora do ar" });
  expect(banco.avisos).toHaveLength(0);
  expect(mocks.atividade).not.toHaveBeenCalled();
});

it("controle: o turno que conclui (fronteira ainda válida) não passa pelo descarte", async () => {
  const banco = bancoFalso();
  banco.jobs.set("job-5336", { status: "running", last_error: null });

  const handler = createCaseReplyTurnHandler({ log: { info() {}, warn() {}, error() {} } } as never);
  await handler(jobDoCaso(), banco.pool, { workerId: "worker" });

  expect(banco.jobs.get("job-5336")).toEqual({ status: "running", last_error: null });
  expect(banco.avisos).toHaveLength(0);
  expect(mocks.atividade).not.toHaveBeenCalled();
});

it("organização em espanhol: o aviso sai traduzido, com os valores depois da tradução", async () => {
  const banco = bancoFalso(CONVERSA, "es");
  banco.jobs.set("job-5336", { status: "running", last_error: null });

  await disporJobAposFalha(banco.pool, jobDoCaso(), "worker", new StaleServiceBoundaryError(), true, log);

  expect(banco.avisos).toHaveLength(1);
  const aviso = banco.avisos[0]!;
  expect(aviso.title).toBe("La respuesta para Marina Prado no se envió");
  expect(aviso.body).toBe(
    "La demanda cambió después de que se escribió la respuesta: el mensaje no se envió. " +
      "Era sobre Reforma da cozinha. " +
      "Abre la conversación para revisar la atención y volver a escribir, si todavía tiene sentido.",
  );
});

it("as duas origens na mesma conversa: o aviso da resposta não some atrás do retorno combinado já aberto", async () => {
  const banco = bancoFalso();
  // O aviso do follow-up (#4696) já aberto para a MESMA conversa, com o mesmo kind.
  banco.avisos.push({
    kind: "followup_descartado",
    refKind: "conversation",
    refId: CONVERSA,
    status: "open",
    title: "Retorno combinado com Marina Prado não vai sair",
    body: "…",
  });
  banco.jobs.set("job-5336", { status: "running", last_error: null });

  await disporJobAposFalha(banco.pool, jobDoCaso(), "worker", new StaleServiceBoundaryError(), true, log);

  expect(banco.avisos.map((a) => a.title)).toEqual([
    "Retorno combinado com Marina Prado não vai sair",
    "A resposta para Marina Prado não foi enviada",
  ]);
});
