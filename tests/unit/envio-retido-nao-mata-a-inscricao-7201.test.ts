/**
 * #7201 — ENVIO RETIDO NÃO É WORKER PARADO.
 *
 * Com o número fora do ar (ou novo, ainda não liberado), o `followup_turn` fica
 * RETIDO na fila: `run_after = 'infinity'`, sem hora para sair. O motor não
 * olhava a fila: gastava os 14 rechecks (~11 h) e encerrava a inscrição com
 * `action_turn_never_completed`. Quando o canal voltava, o turno era liberado
 * para uma inscrição morta e a retomada se perdia.
 *
 * Aqui roda o motor de verdade contra uma loja em memória com a fila modelada: o
 * espaçamento da volta é o de produção (`espacarRetidos`). A leitura do Postgres,
 * a liberação e o gatilho que encerra o turno que sobra estão em
 * `tests/invariants/followup-envio-retido-7201.test.ts` (`pnpm test:db`).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { espacarRetidos } from "@/lib/agent-engine/edge/crm/session-watchdog";
import { PACING_DEFAULTS } from "@/lib/agent-engine/pacing/defaults";
import { createSupabaseAdminClient, runFollowupTick, type AdminClient } from "@/lib/followup/engine";
import type { FlowGraph } from "@/lib/followup/graph-schema";
import { esperaDoEnvioNaFila, rechecksOciososDaAcao, type EnrollmentEventRef, type EnrollmentRow } from "@/lib/followup/node-handlers";
import { completeTurnForEnrollment, type TurnBridgeAdminClient } from "@/lib/followup/turn-bridge";

const MINUTO = 60_000;
const HORA = 60 * MINUTO;
const INICIO = new Date("2026-12-24T20:47:00.000Z");
const ORG = "org-1";

const GRAFO: FlowGraph = {
  nodes: [
    { id: "a1", type: "action", label: "Msg", position: { x: 0, y: 0 }, config: { mode: "ai_message", prompt_hint: "retome" } },
    { id: "e1", type: "end", label: "Fim", position: { x: 0, y: 0 }, config: { outcome: "converted" } },
  ],
  edges: [{ id: "a1-e1", source: "a1", target: "e1", priority: 0, condition: { type: "always" } }],
};

interface Turno {
  id: string;
  inscricao: string;
  status: "pending" | "done";
  runAfter: number;
  retidoDesde: number | null;
}

/** Janela de disparo 24 h: o que se mede é a fila da volta, não a noite. */
const SEM_JANELA = { ...PACING_DEFAULTS, windowStartHour: 0, windowEndHour: 24, allowSunday: true, timezone: "UTC" };

function mundo(quantas = 1) {
  let agora = INICIO.getTime();
  let canalNoAr = true;
  let workerVivo = true;
  const inscricoes = new Map<string, EnrollmentRow>();
  const eventos = new Map<string, EnrollmentEventRef[]>();
  const fila: Turno[] = [];
  const envios: string[] = [];
  const avisos: string[] = [];

  for (let i = 0; i < quantas; i++) {
    const id = `enr-${i}`;
    eventos.set(id, []);
    inscricoes.set(id, {
      id, organization_id: ORG, pointer_id: "ptr", version_id: "ver", contact_id: `contato-${i}`,
      conversation_id: null, current_node_id: "a1", status: "active", next_eval_at: INICIO.toISOString(),
      claimed_until: null, attempts: 0, max_attempts: 5, last_error: null, steps_taken: 0, outcome: null,
      cancel_reason: null, started_at: INICIO.toISOString(), completed_at: null, updated_at: INICIO.toISOString(),
    });
  }

  const db: TurnBridgeAdminClient & AdminClient = {
    async claimDueEnrollments() {
      return [...inscricoes.values()]
        .filter((e) => e.status === "active" && e.next_eval_at !== null && Date.parse(e.next_eval_at) <= agora)
        .map((e) => ({ ...e }));
    },
    async loadEnrollmentById(_org, id) {
      return { ...inscricoes.get(id)! };
    },
    async loadFlowGraph() {
      return GRAFO;
    },
    async loadLeadFacts() {
      return { lead_stage: null, tags: [] };
    },
    async loadEnrollmentEvents(id) {
      return [...eventos.get(id)!];
    },
    async loadLastInboundBody() {
      return null;
    },
    async insertEnrollmentEvent(e) {
      const lista = eventos.get(e.enrollment_id)!;
      if (lista.some((x) => x.idempotency_key === e.idempotency_key)) return { inserted: false };
      lista.push({ node_id: e.node_id, event_type: e.event_type, payload: e.payload, idempotency_key: e.idempotency_key });
      return { inserted: true };
    },
    async updateEnrollment(id, _org, patch) {
      Object.assign(inscricoes.get(id)!, patch);
    },
    async loadFlowPointerName() {
      return "Fluxo";
    },
    async insertDeadInboxItem(item) {
      avisos.push(item.body);
    },
    async persistirRespostaFollowup() {},
    async turnoDeEnvioPendente(e) {
      const t = fila.find((x) => x.inscricao === e.id && x.status === "pending");
      if (!t) return null;
      return {
        retido: t.retidoDesde !== null,
        canal_segura: !canalNoAr,
        run_after: t.retidoDesde !== null ? null : new Date(t.runAfter).toISOString(),
      };
    },
  };

  /** O que o worker 24/7 faz num minuto: retém, libera espaçado e envia o vencido. */
  async function worker() {
    if (!workerVivo) return;
    const pendentes = fila.filter((t) => t.status === "pending");
    if (!canalNoAr) {
      for (const t of pendentes) t.retidoDesde ??= agora;
      return;
    }
    const soltos = pendentes.filter((t) => t.retidoDesde !== null).sort((a, b) => a.runAfter - b.runAfter);
    const agenda = espacarRetidos(soltos.map((t) => new Date(t.runAfter)), new Date(agora), SEM_JANELA);
    soltos.forEach((t, i) => Object.assign(t, { retidoDesde: null, runAfter: agenda[i]!.getTime() }));
    for (const t of pendentes.filter((x) => x.retidoDesde === null && x.runAfter <= agora)) {
      t.status = "done";
      // A mesma régua do handler: turno de inscrição encerrada não vira mensagem.
      if (inscricoes.get(t.inscricao)!.status !== "active") continue;
      envios.push(t.inscricao);
      await completeTurnForEnrollment(db, ORG, t.inscricao, "a1", { kind: "sent" }, () => new Date(agora), t.id);
    }
  }

  return {
    inscricoes,
    eventos,
    fila,
    envios,
    avisos,
    canal: (noAr: boolean) => void (canalNoAr = noAr),
    mataWorker: () => void (workerVivo = false),
    vivas: () => [...inscricoes.values()].filter((e) => e.status === "active").length,
    /** Minuto a minuto. O motor roda ANTES do worker: é a ordem ruim da corrida. */
    async passa(ms: number) {
      for (const fim = agora + ms; agora < fim; agora += MINUTO) {
        await runFollowupTick({
          db,
          clock: () => new Date(agora),
          enqueueJob: async (j) =>
            void fila.push({
              id: `job-${fila.length}`, inscricao: j.payload.followup_enrollment_id,
              status: "pending", runAfter: agora, retidoDesde: null,
            }),
        });
        await worker();
      }
    },
  };
}

describe("#7201 — canal fora do ar", () => {
  it("⭐ 66 h fora: a inscrição continua viva e envia uma única vez na volta", async () => {
    const m = mundo();
    m.canal(false);
    await m.passa(66 * HORA);
    expect(m.inscricoes.get("enr-0")).toMatchObject({ status: "active", cancel_reason: null, current_node_id: "a1" });
    expect(m.envios).toEqual([]);

    m.canal(true);
    await m.passa(2 * HORA);
    expect(m.envios).toEqual(["enr-0"]);
    expect(m.fila).toHaveLength(1);
    expect(m.inscricoes.get("enr-0")!.status).toBe("completed");
    expect(m.avisos).toEqual([]);
  });

  it("⭐ 10 dias fora: a espera não gasta passo, então o teto de passos (`max_steps`) também não a mata", async () => {
    const m = mundo();
    m.canal(false);
    await m.passa(240 * HORA);
    expect(m.inscricoes.get("enr-0")!.status).toBe("active");
    expect(m.inscricoes.get("enr-0")!.steps_taken).toBeLessThan(5);
    // E o histórico não ganha uma linha por hora de queda.
    expect(m.eventos.get("enr-0")!.length).toBeLessThan(6);
  });

  it("⭐ 27 liberadas juntas (mais de 2 h de fila): nenhuma morre esperando a vez, e cada uma envia uma vez", async () => {
    const m = mundo(27);
    m.canal(false);
    await m.passa(66 * HORA);
    expect(m.vivas()).toBe(27);

    m.canal(true);
    await m.passa(HORA);
    expect(m.envios.length).toBeGreaterThan(5);
    expect(m.envios.length).toBeLessThan(27);

    await m.passa(3 * HORA);
    expect([...m.envios].sort()).toEqual([...m.inscricoes.keys()].sort());
    expect(m.avisos).toEqual([]);
  }, 30_000);

  it("⭐ fila da volta mais longa que o orçamento (170 envios, 14 h): a última também envia", async () => {
    // Aqui zerar a conta na retenção não basta: quem salva é a hora marcada.
    const m = mundo(170);
    m.canal(false);
    await m.passa(HORA);
    m.canal(true);
    await m.passa(15 * HORA);
    expect(m.avisos).toEqual([]);
    expect(new Set(m.envios).size).toBe(170);
    expect(m.envios).toHaveLength(170);
  }, 30_000);

  it("a queda que começa com a conta já no fim ainda salva a inscrição", async () => {
    const m = mundo();
    m.mataWorker();
    await m.passa(9 * HORA);
    // O turno parado é retido agora: a prova de vida zera a conta.
    m.canal(false);
    m.fila[0]!.retidoDesde = 0;
    await m.passa(48 * HORA);
    expect(m.inscricoes.get("enr-0")!.status).toBe("active");
  });
});

describe("#7201 — worker parado de verdade continua terminando em `dead`", () => {
  const morta = { status: "dead", cancel_reason: "action_turn_never_completed" };

  it("canal no ar e ninguém pega o turno", async () => {
    const m = mundo();
    m.mataWorker();
    await m.passa(13 * HORA);
    expect(m.inscricoes.get("enr-0")).toMatchObject(morta);
    expect(m.avisos).toHaveLength(1);
  });

  it("o canal voltou, mas o worker morreu antes de soltar o turno: a marca sozinha não é prova de vida", async () => {
    const m = mundo();
    m.canal(false);
    await m.passa(24 * HORA);
    m.mataWorker();
    m.canal(true);
    await m.passa(14 * HORA);
    expect(m.fila[0]!.retidoDesde).not.toBeNull();
    expect(m.inscricoes.get("enr-0")).toMatchObject(morta);
  });

  it("o worker soltou os turnos com hora marcada e morreu: o prazo recomeça e acaba", async () => {
    const m = mundo(3);
    m.canal(false);
    await m.passa(24 * HORA);
    m.canal(true);
    await m.passa(MINUTO);
    m.mataWorker();
    await m.passa(14 * HORA);
    expect(m.envios).toEqual(["enr-0"]);
    expect(m.inscricoes.get("enr-2")).toMatchObject(morta);
  });
});

it("a rechecagem comum continua contando; só a que achou o envio em espera zera a conta", () => {
  const ev = (payload: Record<string, unknown> | null): EnrollmentEventRef => ({
    node_id: "a1", idempotency_key: null, event_type: "action_recheck", payload,
  });
  expect(rechecksOciososDaAcao([ev(null), ev({}), ev({ envio_em_espera: false })], "a1")).toBe(3);
  expect(rechecksOciososDaAcao([ev({}), ev({ envio_em_espera: true }), ev({})], "a1")).toBe(1);
});

describe("#7201 — a leitura da fila que o cron de produção usa (PostgREST)", () => {
  type Linha = Record<string, unknown> | null;
  /** Devolve a linha de cada tabela e guarda os filtros pedidos. */
  function banco(tabelas: Record<string, Linha>) {
    const filtros: string[] = [];
    const from = (tabela: string) => {
      const consulta = {
        select: () => consulta,
        order: () => consulta,
        limit: () => consulta,
        eq: (coluna: string, valor: unknown) => {
          filtros.push(`${tabela}.${coluna}=${String(valor)}`);
          return consulta;
        },
        maybeSingle: async () => ({ data: tabelas[tabela] ?? null, error: null }),
      };
      return consulta;
    };
    return { filtros, admin: { from } as unknown as SupabaseClient };
  }
  const inscricao = mundo().inscricoes.get("enr-0")!;
  const ler = (tabelas: Record<string, Linha>) =>
    createSupabaseAdminClient(banco(tabelas).admin).turnoDeEnvioPendente!(inscricao);

  const RETIDO = {
    run_after: "infinity",
    payload: { held_run_after: "2026-12-24T20:47:00Z", held_channel_session_id: "canal-1" },
  };
  const canal = (status: string, archived_at: string | null = null) => ({ status, archived_at });

  it.each<[string, Record<string, Linha>, boolean]>([
    ["canal fora do ar", { channel_sessions: canal("STOPPED") }, true],
    ["número em hold de saúde", { channel_sessions: canal("WORKING"), channel_session_health: { health_hold_active: true } }, true],
    ["canal de volta", { channel_sessions: canal("WORKING"), channel_session_health: { health_hold_active: false } }, false],
    ["canal arquivado não volta", { channel_sessions: canal("STOPPED", "2026-12-25T00:00:00Z") }, false],
    ["canal apagado não volta", {}, false],
  ])("retido, %s", async (_nome, tabelas, segura) => {
    expect(await ler({ job_queue: RETIDO, ...tabelas })).toEqual({ retido: true, canal_segura: segura, run_after: null });
  });

  // O PostgREST entrega texto; o driver `pg`, `Date`. A leitura vale para as duas.
  it.each<[string, (iso: string) => unknown]>([
    ["texto", (iso) => iso],
    ["`Date`", (iso) => new Date(iso)],
  ])("sem a marca, devolve o horário (data como %s)", async (_nome, forma) => {
    const run_after = "2026-12-27T15:00:00.400Z";
    const created_at = "2026-12-27T15:00:00.100Z";
    const linha = (marcado: string) => ({ run_after: forma(marcado), created_at: forma(created_at), payload: {} });
    expect(await ler({ job_queue: linha(run_after) })).toEqual({ retido: false, canal_segura: false, run_after });
    expect(await ler({ job_queue: linha(created_at) })).toEqual({ retido: false, canal_segura: false, run_after: null });
  });

  it("sem turno pendente, null", async () => {
    expect(await ler({})).toBeNull();
  });

  it("turno recém-enfileirado não tem hora marcada, mesmo com o relógio do motor atrás do banco", async () => {
    // `run_after` e `created_at` nascem do mesmo `now()` do Postgres.
    const now = "2026-12-27T15:00:00.123456+00:00";
    const turno = await ler({ job_queue: { run_after: now, created_at: now, payload: {} } });
    expect(turno).toEqual({ retido: false, canal_segura: false, run_after: null });
    expect(esperaDoEnvioNaFila(turno, new Date("2026-12-27T14:59:59.873Z"))).toBeNull();
  });

  it("só olha o turno pendente desta organização, desta inscrição e deste nó", async () => {
    const b = banco({});
    await createSupabaseAdminClient(b.admin).turnoDeEnvioPendente!(inscricao);
    expect(b.filtros).toEqual([
      "job_queue.organization_id=org-1",
      "job_queue.contact_id=contato-0",
      "job_queue.kind=followup_turn",
      "job_queue.status=pending",
      "job_queue.payload->>followup_enrollment_id=enr-0",
      "job_queue.payload->>node_id=a1",
    ]);
  });
});
