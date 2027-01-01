/**
 * #6130 — A PAUSA DA IA NO MEIO DE UM PASSO DE FOLLOW-UP NÃO PODE TERMINAR O PASSO.
 *
 * ## O defeito
 *
 * O silêncio da conversa era lido UMA vez, antes do passo. Um passo com várias
 * mídias sai como VÁRIAS bolhas, com o throttle + jitter do número entre elas
 * (`followup-turn.ts`, laço das bolhas) — e a única régua reconferida a cada
 * bolha era a da vez do turno (`requireCurrentAutonomousTurn`), que vê revogação
 * e devolução ao automático, não `bot_silenced_until`. Resultado: a pessoa pausa
 * a IA (sem assumir a conversa) no meio do passo, e as mídias restantes saem do
 * mesmo jeito.
 *
 * ## O que este arquivo prende
 *
 * - pausa que chega DEPOIS da primeira bolha: as seguintes NÃO saem — o
 *   `channel.send` para na primeira;
 * - o passo NÃO é cancelado (`skipped` cancelaria a inscrição) nem contado como
 *   enviado: o enrollment recebe o `deferred` que o portão do começo do passo
 *   usaria, com a mesma `reason` (`pessoa_no_comando`);
 * - o job adiado é o MESMO (`rescheduleJob`), sem gastar tentativa: job de id
 *   novo reenviaria a bolha 1, porque a identidade do ledger é `(job_id, seq)`;
 * - ainda pausado na reconferência (portão do começo), ou retomada que cai na
 *   janela fechada ou na colisão de repetição: o adiamento passa pelo cron, que
 *   cria um job de id novo, e o payload dele leva quantas bolhas já saíram — a
 *   retomada continua da que falta, sem reenviar nenhuma;
 * - controle: sem pausa nenhuma, todas as bolhas saem e o passo conclui `sent`.
 *
 * ## Sabotagem prevista
 *
 * Tirar a reconferência do laço (voltar a ler o silêncio só antes do passo)
 * deixa o caso principal vermelho: `send` volta a ser chamado três vezes e o
 * resultado do turno vira `sent`. Devolver o código e rodar de novo volta ao
 * verde.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { JobRow } from "@/lib/agent-engine/queue/queue";

const runBeforeSend = vi.fn(async (args: Record<string, unknown>) => {
  await (args.send as (b: string) => Promise<unknown>)(args.body as string);
  return { status: "sent", outcome: { kind: "sent" }, trace: [] };
});
vi.mock("@/lib/agent-engine/guardrails/before-send", () => ({ runBeforeSend }));

/** A janela própria do fluxo: `null` = aberta; uma data = fechada até lá. */
const janelaDoFluxo: { abreEm: Date | null } = { abreEm: null };
vi.mock("@/lib/agent-engine/agent/janela-de-followup", () => ({
  followupPublicadoDoEnrollment: vi.fn(async () => ({ send_window: { ligada: true } })),
  proximaAberturaDoFollowup: vi.fn(() => janelaDoFluxo.abreEm),
}));

/**
 * A PAUSA É LIDA ANTES DE CADA BOLHA. O estado começa liberado — é o portão do
 * começo do passo dizendo "pode falar" — e vira pausado no meio do passo, como
 * o clique de "Pausar a IA" que chega entre uma bolha e a seguinte. Pausa SEM
 * ninguém assumir: `bot_silenced_until` no futuro e `assigned_to_user_id` nulo.
 */
const estado = { pausada: false };
vi.mock("@/lib/agent-engine/agent/human-handoff", () => ({
  isLeadInHandoff: vi.fn(async () => estado.pausada),
}));

vi.mock("@/lib/agent-engine/edge/crm/get-lead-context", () => ({
  getLeadContext: vi.fn(async () => ({
    ok: true,
    context: { contact: { is_blocked: false } },
    lgpd: { isAnonymized: false, isProspecting: false, legalBasis: {} },
  })),
}));

const runAgentTurn = vi.fn(async () => undefined);
vi.mock("@/lib/agent-engine/agent/inbound-turn", async (original) => ({
  ...(await original<typeof import("@/lib/agent-engine/agent/inbound-turn")>()),
  runAgentTurn,
}));
vi.mock("@/lib/agent-engine/edge/crm/send-ledger", () => ({
  resultadoDoEnvioDoFollowup: vi.fn(async () => ({ kind: "sent" })),
}));

const ORG = "org-1";
const LEAD = "lead-1";
const CONVERSA = "conversa-1";
const CANAL = "canal-1";
const INSCRICAO = "11111111-1111-4111-8111-111111111111";
const TEMPLATE = "22222222-2222-4222-8222-222222222222";
const ARQUIVO_FOTO = "aaaa1111-1111-4111-8111-111111111111.png";
const ARQUIVO_VIDEO = "cccc3333-3333-4333-8333-333333333333.mp4";
const ARQUIVO_AUDIO = "bbbb2222-2222-4222-8222-222222222222.ogg";
const HORA = 3_600_000;
const TEXTO = "Oi! Separei as fotos e o áudio que você pediu.";

const boundary = { organization_id: ORG, contact_id: LEAD, conversation_id: CONVERSA, service_revision: 1, demanda_id: null, demanda_revision: null };

const CAMINHO_FOTO = `${ORG}/templates/${TEMPLATE}/${ARQUIVO_FOTO}`;
const CAMINHO_VIDEO = `${ORG}/templates/${TEMPLATE}/${ARQUIVO_VIDEO}`;
const CAMINHO_AUDIO = `${ORG}/templates/${TEMPLATE}/${ARQUIVO_AUDIO}`;

function job(payload: Record<string, unknown>): JobRow {
  return {
    id: "job-1",
    organization_id: ORG,
    contact_id: LEAD,
    kind: "followup_turn",
    source_event_id: null,
    payload: {
      followup_enrollment_id: INSCRICAO,
      node_id: "passo",
      purpose: "send_message",
      ...payload,
      service_boundary: boundary,
    },
    status: "running",
    priority: 0,
    run_after: new Date(),
    attempts: 1,
    max_attempts: 3,
    last_error: null,
    locked_by: "w1",
    locked_at: new Date(),
    claim_acquired_at: new Date().toISOString(),
    created_at: new Date(),
  } as JobRow;
}

/** O passo: uma Resposta rápida com TEXTO e TRÊS mídias — três bolhas físicas. */
const RESPOSTA_MULTIMIDIA = {
  texto: TEXTO,
  midias: [
    { storage_path: CAMINHO_FOTO, media_mime: "image/png", media_size_bytes: 1234 },
    { storage_path: CAMINHO_VIDEO, media_mime: "video/mp4", media_size_bytes: 2345 },
    { storage_path: CAMINHO_AUDIO, media_mime: "audio/ogg", media_size_bytes: 4321 },
  ],
};

/** As bolhas que o ledger guarda, na identidade do banco: `job_id` e `seq`. */
type LinhaDoLedger = { jobId: string; seq: number };

function fakePool(ledger: LinhaDoLedger[] = []) {
  const sqls: Array<{ sql: string; params: unknown[] }> = [];
  const query = vi.fn(async (sql: string, params: unknown[] = []): Promise<{ rows: Array<Record<string, unknown>> }> => {
    sqls.push({ sql, params });
    if (/select l\.seq from send_ledger l/.test(sql)) {
      return { rows: ledger.filter((l) => l.jobId === params[1]).map(({ seq }) => ({ seq })) };
    }
    if (sql.includes("d.fechada_em::text")) return { rows: [{ ...boundary, status: "open", demanda_fechada_em: null }] };
    if (/from message_templates/.test(sql)) return { rows: [{ body: RESPOSTA_MULTIMIDIA.texto, midias: RESPOSTA_MULTIMIDIA.midias }] };
    if (/select s\.provider, c\.last_inbound_at, c\.last_outbound_at/.test(sql)) {
      return {
        rows: [
          {
            provider: "zernio",
            last_inbound_at: new Date(Date.now() - 2 * HORA),
            last_outbound_at: new Date(Date.now() - 3 * HORA),
          },
        ],
      };
    }
    if (/from channel_sessions s/.test(sql)) {
      return { rows: [{ provider: "zernio", last_inbound_at: new Date(Date.now() - 2 * HORA) }] };
    }
    // `aplicarPessoaNoComandoAoTurno` — a régua do portão do passo, reconferida
    // a cada bolha: política `pause` (o default da coluna) e sem a opção #3974.
    // Tem de vir ANTES do ramo de `conversations`: esta consulta lê
    // `conversations v` na subconsulta do silêncio.
    if (/from followup_enrollments e/.test(sql)) {
      return {
        rows: [
          {
            status: "active",
            current_node_id: "passo",
            steps_taken: 0,
            handoff_policy: "pause",
            send_when_assigned: false,
            fim_do_silencio_ms: null,
          },
        ],
      };
    }
    // A cerca da vez do turno (`requireCurrentAutonomousTurn`) lê o job vivo.
    if (/select exists\(select 1 from job_queue j/.test(sql)) return { rows: [{ current: true }] };
    // `rescheduleJob` devolve a MESMA linha do job para 'pending'.
    if (/update job_queue/.test(sql)) return { rows: [{ id: "job-1", status: "pending" }] };
    // O caminho antigo de reentrada (`rescheduleReentry` → cron `at`) devolve uma
    // linha: sem o conserto, o cron nasce e as asserções veem o job novo; com o
    // conserto, nenhum `insert into cron_jobs` é emitido.
    if (/insert into cron_jobs/.test(sql)) {
      return {
        rows: [
          {
            id: "cron-1",
            organization_id: ORG,
            contact_id: LEAD,
            kind: "at",
            payload: params[7],
            next_run_at: params[8],
          },
        ],
      };
    }
    if (/from conversations/.test(sql)) return { rows: [{ id: CONVERSA, channel_session_id: CANAL, archived_at: null }] };
    if (/select name, display_name from contacts/.test(sql)) return { rows: [{ name: "Ana", display_name: null }] };
    if (sql.includes("select current_node_id, status from followup_enrollments")) {
      return { rows: [{ current_node_id: "passo", status: "active" }] };
    }
    return { rows: [] };
  });
  return { pool: { query } as never, query, sqls };
}

function deps({ pausarAposOPrimeiroEnvio = true, send: sendInjetado }: { pausarAposOPrimeiroEnvio?: boolean; send?: ReturnType<typeof vi.fn> } = {}) {
  // Contador próprio: `send.mock.calls` só é preenchido DEPOIS que a
  // implementação retorna, então lê-lo aqui dentro sempre daria 0/1 atrasado.
  let entregues = 0;
  const sendPadrao = vi.fn(async (_input: Record<string, unknown>) => {
    entregues += 1;
    // A pausa chega ENTRE as bolhas: depois da primeira entrega, a IA é pausada
    // sem ninguém assumir a conversa.
    if (pausarAposOPrimeiroEnvio && entregues === 1) estado.pausada = true;
    return { kind: "sent" as const, idempotencyKey: "k", messageId: "m" };
  });
  const send = sendInjetado ?? sendPadrao;
  const completeFollowupTurn = vi.fn(async () => undefined);
  const assinador = vi.fn(async (caminho: string) => `https://storage.exemplo/${caminho}?assinado=1`);
  const sleep = vi.fn(async (_ms: number) => undefined);
  const d = {
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    crmCfg: {},
    llmCfg: {},
    knobs: {},
    channel: () => ({ send }),
    completeFollowupTurn,
    assinadorDeMidiaDaResposta: assinador,
    sleep,
  } as never;
  return { d, send, completeFollowupTurn, sleep };
}

function resultadoDoTurno(completeFollowupTurn: ReturnType<typeof vi.fn>): {
  kind: string;
  reason?: string;
  until?: Date;
} {
  const entrada = (completeFollowupTurn.mock.calls[0] as unknown[] | undefined)?.[1] as
    | { result: { kind: string; reason?: string; until?: Date } }
    | undefined;
  return entrada?.result ?? { kind: "(não chamou)" };
}

let criarHandler: typeof import("@/lib/agent-engine/agent/followup-turn").createFollowupTurnHandler;

beforeAll(async () => {
  ({ createFollowupTurnHandler: criarHandler } = await import("@/lib/agent-engine/agent/followup-turn"));
}, 60_000);

// Relógio fixo DENTRO da janela anti-ban, como o teste irmão das bolhas (#5277).
beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-20T15:00:00.000Z"));
});
afterAll(() => {
  vi.useRealTimers();
});

beforeEach(() => {
  estado.pausada = false;
  janelaDoFluxo.abreEm = null;
  runBeforeSend.mockClear();
  runAgentTurn.mockClear();
});

describe("followup-pausa-para-o-passo", () => {
  it("pausa no meio do passo não envia as mídias restantes", async () => {
    const { d, send, completeFollowupTurn, sleep } = deps();
    const { pool, sqls } = fakePool();

    // O turno termina por `JobSettledError`: o job já foi adiado pelo próprio
    // run (`rescheduleJob`), então o worker não o conclui nem o re-tenta.
    //
    // O erro é CAPTURADO antes das asserções (e não esperado primeiro) para que
    // a primeira leitura do vermelho seja a do envio: na `main` o passo não para,
    // e o que se vê é "3 bolhas enviadas", não uma promessa que resolveu.
    const erro = await criarHandler(d)(job({ template_id: TEMPLATE }), pool, {
      workerId: "w1",
    }).then(
      () => null,
      (e: unknown) => e,
    );

    // O passo tinha TRÊS bolhas (foto com legenda, vídeo, áudio) e SÓ A PRIMEIRA saiu.
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![0]).toMatchObject({ seq: 1, body: TEXTO, media: { type: "image" } });
    // A segunda bolha nem chegou a sair: o laço pagou só o throttle anti-ban que
    // antecede a bolha interrompida, e nenhuma outra foi enviada.
    expect(sleep).toHaveBeenCalledTimes(1);

    // O job saiu de 'running' por decisão do run — quem o devolve à fila é o
    // `rescheduleJob` de dentro do passo, não o worker.
    expect(erro).toMatchObject({ name: "job_settled" });

    // O passo NÃO foi cancelado nem contado como enviado: o enrollment recebe o
    // adiamento do portão do começo do passo, com a mesma `reason`.
    const resultado = resultadoDoTurno(completeFollowupTurn);
    expect(resultado.kind).toBe("deferred");
    expect(resultado.reason).toBe("pessoa_no_comando");
    expect(resultado.until?.getTime()).toBeGreaterThan(Date.now());

    // O job adiado é o MESMO (id preservado — a bolha 1 não sai de novo na
    // retomada) e nenhum cron de reagendamento foi criado no lugar dele.
    const voltaParaAFila = sqls.filter((q) => /update job_queue/.test(q.sql));
    expect(voltaParaAFila).toHaveLength(1);
    expect(voltaParaAFila[0]!.params[0]).toBe("job-1");
    expect(voltaParaAFila[0]!.sql).toContain("status = 'pending'");
    expect(sqls.some((q) => /insert into cron_jobs/.test(q.sql))).toBe(false);
  });

  /**
   * A RETOMADA QUE CAI NUM ADIAMENTO. Quem libera a IA às 22h30 com a janela em
   * 7h–22h faz o passo retomar fora da janela. Esse adiamento passa pelo cron,
   * que cria um job de ID NOVO, e o ledger `(job_id, seq)` não conhece a bolha 1
   * no job novo. O job novo tem de saber quantas já saíram.
   */
  const ABERTURA = new Date("2026-10-21T10:00:00.000Z");
  it.each([
    {
      adiamento: "ainda pausado na reconferência",
      reason: "pessoa_no_comando",
      fechar: () => {
        estado.pausada = true;
      },
    },
    {
      adiamento: "janela do fluxo",
      reason: "followup_send_window",
      fechar: () => {
        janelaDoFluxo.abreEm = ABERTURA;
      },
    },
    {
      adiamento: "janela anti-ban do canal",
      reason: "outside_window",
      fechar: () => {
        runBeforeSend.mockImplementationOnce(
          async () => ({ status: "vetoed", code: "outside_window", nextAllowedAt: ABERTURA, trace: [] }) as never,
        );
      },
    },
    {
      adiamento: "colisão de repetição",
      reason: "mass_identical",
      fechar: () => {
        runBeforeSend.mockImplementationOnce(
          async () => ({ status: "vetoed", code: "mass_identical", trace: [] }) as never,
        );
      },
    },
  ])("retomada adiada ($adiamento): o job novo não reenvia a bolha que já saiu", async ({ reason, fechar }) => {
    const ledger: LinhaDoLedger[] = [];
    const entregues: LinhaDoLedger[] = [];
    const send = vi.fn(async (input: Record<string, unknown>) => {
      const linha = { jobId: String(input.jobId), seq: Number(input.seq) };
      const chave = `${linha.jobId}:${linha.seq}`;
      if (ledger.some((l) => l.jobId === linha.jobId && l.seq === linha.seq)) {
        return { kind: "already_sent" as const, idempotencyKey: chave, messageId: null };
      }
      ledger.push(linha);
      entregues.push(linha);
      if (entregues.length === 1) estado.pausada = true;
      return { kind: "sent" as const, idempotencyKey: chave, messageId: "m" };
    });
    const { d, completeFollowupTurn } = deps({ send });
    const { pool, sqls } = fakePool(ledger);

    // 1º run: a bolha 1 sai e a pausa interrompe o passo.
    await criarHandler(d)(job({ template_id: TEMPLATE }), pool, { workerId: "w1" }).catch((e: unknown) => {
      expect(e).toMatchObject({ name: "job_settled" });
    });
    expect(entregues).toEqual([{ jobId: "job-1", seq: 1 }]);

    // 2º run: a IA foi liberada, mas o passo caiu num adiamento. Nada sai.
    estado.pausada = false;
    fechar();
    completeFollowupTurn.mockClear();
    await criarHandler(d)(job({ template_id: TEMPLATE }), pool, { workerId: "w1" });
    expect(entregues).toHaveLength(1);
    expect(resultadoDoTurno(completeFollowupTurn)).toMatchObject({ kind: "deferred", reason });
    const cron = sqls.find((q) => /insert into cron_jobs/.test(q.sql));
    expect(cron, "o adiamento tem de reagendar o passo").toBeDefined();
    const bruto = cron!.params.find((p) => JSON.stringify(p)?.includes("reschedule_of"));
    const payloadDoJobNovo = (typeof bruto === "string" ? JSON.parse(bruto) : bruto) as Record<string, unknown>;

    // 3º run: o cron entrega um job de ID NOVO, com a janela aberta.
    janelaDoFluxo.abreEm = null;
    estado.pausada = false;
    completeFollowupTurn.mockClear();
    await criarHandler(d)({ ...job(payloadDoJobNovo), id: "job-2" } as JobRow, pool, { workerId: "w1" });

    // Cada bolha chegou uma vez: a 1 pelo job antigo, a 2 e a 3 pelo novo.
    expect(entregues).toEqual([
      { jobId: "job-1", seq: 1 },
      { jobId: "job-2", seq: 2 },
      { jobId: "job-2", seq: 3 },
    ]);
    expect(resultadoDoTurno(completeFollowupTurn)).toMatchObject({ kind: "sent" });
  });

  it("todas as bolhas já tinham saído quando o passo foi adiado: o job novo conclui sem enviar nada", async () => {
    const { d, send, completeFollowupTurn } = deps({ pausarAposOPrimeiroEnvio: false });
    const { pool } = fakePool();

    await criarHandler(d)(job({ template_id: TEMPLATE, bolhas_ja_entregues: 3 }), pool, { workerId: "w1" });

    expect(send).not.toHaveBeenCalled();
    expect(resultadoDoTurno(completeFollowupTurn)).toMatchObject({ kind: "sent" });
  });

  it("controle: sem pausa, o passo multimídia sai inteiro e conclui `sent`", async () => {
    const { d, send, completeFollowupTurn } = deps({ pausarAposOPrimeiroEnvio: false });
    const { pool } = fakePool();

    await criarHandler(d)(job({ template_id: TEMPLATE }), pool, { workerId: "w1" });

    // As três bolhas saíram: a reconferência não corta a conversa sem pausa.
    expect(send).toHaveBeenCalledTimes(3);
    expect(send.mock.calls.map((c) => (c[0] as { seq: number }).seq)).toEqual([1, 2, 3]);
    expect(resultadoDoTurno(completeFollowupTurn).kind).toBe("sent");
  });
});
