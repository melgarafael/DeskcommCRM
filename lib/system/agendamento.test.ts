import { beforeEach, describe, expect, it, vi } from "vitest";

import { confirmedRuntime } from "@/tests/helpers/runtime-confirmation";

const mocks = vi.hoisted(() => ({
  audit: vi.fn(),
  warn: vi.fn(),
  db: null as unknown,
}));
vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));
vi.mock("@/lib/logger", () => ({ logger: { warn: mocks.warn, info: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => mocks.db }));

import {
  ANTECEDENCIA_MAXIMA_MS,
  ANTECEDENCIA_MINIMA_MS,
  ATRASO_TOLERADO_MS,
  agendamentoDaTela,
  avisoDaAtualizacao,
  calcularAviso,
  despacharAgendamentoVencido,
  invalidarAvisoDaAtualizacao,
  lerAgendamentoAtivo,
  recusaDoHorario,
  runVeioDeAgendamento,
  type LinhaDoAgendamento,
  type LinhaDoRun,
  type RetratoDoAgendamento,
} from "./agendamento";

// ── Um banco de mentira, com fila de respostas por `tabela.operação` ─────────────

type Resposta = { data?: unknown; error?: { message: string; code?: string } | null };
interface Chamada {
  tabela: string;
  op: string;
  payload?: unknown;
  /** Os `lte`/`gte` da consulta: `[coluna, valor]`. */
  limites?: Array<[string, string, unknown]>;
}

function bancoDeMentira(respostas: Record<string, Resposta[]> = {}) {
  const chamadas: Chamada[] = [];
  const proxima = (chave: string): Resposta => {
    const fila = respostas[chave] ?? [];
    return fila.length > 0 ? fila.shift()! : { data: null, error: null };
  };
  const db = {
    from(tabela: string) {
      let op = "select";
      const q: Record<string, unknown> = {};
      const limites: Array<[string, string, unknown]> = [];
      const encadeia = () => q;
      for (const nome of ["select", "in", "eq", "order", "limit"]) q[nome] = encadeia;
      for (const nome of ["lte", "gte"]) {
        q[nome] = (coluna: string, valor: unknown) => {
          limites.push([nome, coluna, valor]);
          return q;
        };
      }
      q.update = (payload: unknown) => {
        op = "update";
        chamadas.push({ tabela, op, payload });
        return q;
      };
      q.maybeSingle = async () => {
        if (op === "select") chamadas.push({ tabela, op, limites });
        return { error: null, ...proxima(`${tabela}.${op}`) };
      };
      return q;
    },
    rpc: async (nome: string, args: unknown) => {
      chamadas.push({ tabela: nome, op: "rpc", payload: args });
      return { error: null, ...proxima(`rpc.${nome}`) };
    },
  };
  return { db, chamadas };
}

const AGORA = new Date("2026-12-20T06:00:00.000Z");
const minutos = (n: number) => n * 60 * 1000;

function agendamento(parcial: Partial<LinhaDoAgendamento> = {}): LinhaDoAgendamento {
  return {
    id: "ag-1",
    status: "scheduled",
    scheduled_at: "2026-12-20T08:00:00.000Z",
    created_at: "2026-12-19T12:00:00.000Z",
    to_version: "1.1.0",
    deferred_reason: null,
    run_id: null,
    ...parcial,
  };
}
function run(parcial: Partial<LinhaDoRun> = {}): LinhaDoRun {
  return {
    status: "dispatched",
    dispatched_at: "2026-12-20T05:59:00.000Z",
    scheduled_for: null,
    log_tail: "",
    ...parcial,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  invalidarAvisoDaAtualizacao();
});

describe("recusaDoHorario — 30 minutos a 30 dias", () => {
  it("recusa menos de 30 minutos e aceita exatamente 30", () => {
    expect(recusaDoHorario(new Date(AGORA.getTime() + minutos(29)), AGORA)).toMatch(/30 minutos/);
    expect(recusaDoHorario(new Date(AGORA.getTime() + ANTECEDENCIA_MINIMA_MS), AGORA)).toBeNull();
  });
  it("recusa mais de 30 dias e aceita exatamente 30", () => {
    expect(recusaDoHorario(new Date(AGORA.getTime() + ANTECEDENCIA_MAXIMA_MS), AGORA)).toBeNull();
    expect(
      recusaDoHorario(new Date(AGORA.getTime() + ANTECEDENCIA_MAXIMA_MS + 1000), AGORA),
    ).toMatch(/30 dias/);
  });
  it("recusa o passado", () => {
    expect(recusaDoHorario(new Date(AGORA.getTime() - minutos(5)), AGORA)).not.toBeNull();
  });
});

describe("calcularAviso", () => {
  it("sem agendamento, sem aviso", () => {
    expect(calcularAviso(null, AGORA)).toBeNull();
  });

  it("agendada: devolve só o início e a fase — nunca versão, autor ou motivo", () => {
    const aviso = calcularAviso(
      { agendamento: agendamento({ deferred_reason: "run_in_progress" }), run: null },
      AGORA,
    );
    expect(aviso).toEqual({ inicio_previsto: "2026-12-20T08:00:00.000Z", fase: "agendada" });
    expect(Object.keys(aviso ?? {}).sort()).toEqual(["fase", "inicio_previsto"]);
  });

  it("agendada: segue valendo até 30 min depois do horário e some depois disso", () => {
    const retrato: RetratoDoAgendamento = { agendamento: agendamento(), run: null };
    const horario = Date.parse("2026-12-20T08:00:00.000Z");
    expect(calcularAviso(retrato, new Date(horario + ATRASO_TOLERADO_MS))?.fase).toBe("agendada");
    expect(calcularAviso(retrato, new Date(horario + ATRASO_TOLERADO_MS + 1))).toBeNull();
  });

  it("em andamento: o agendamento foi despachado e o run segue dispatched", () => {
    const aviso = calcularAviso(
      { agendamento: agendamento({ status: "dispatched", run_id: "run-1" }), run: run() },
      AGORA,
    );
    expect(aviso).toEqual({ inicio_previsto: "2026-12-20T08:00:00.000Z", fase: "em_andamento" });
  });

  it("em andamento esperando a janela: o início é o do run, não o do agendamento", () => {
    const aviso = calcularAviso(
      {
        agendamento: agendamento({ status: "dispatched", run_id: "run-1" }),
        run: run({
          scheduled_for: "2026-12-21T03:00:00.000Z",
          log_tail: "Aguardando: fora_da_janela",
        }),
      },
      AGORA,
    );
    expect(aviso).toEqual({ inicio_previsto: "2026-12-21T03:00:00.000Z", fase: "em_andamento" });
  });

  it("espera por outro motivo NÃO corrige o início", () => {
    const aviso = calcularAviso(
      {
        agendamento: agendamento({ status: "dispatched", run_id: "run-1" }),
        run: run({
          scheduled_for: "2026-12-21T03:00:00.000Z",
          log_tail: "Aguardando: atividade_recente",
        }),
      },
      AGORA,
    );
    expect(aviso?.inicio_previsto).toBe("2026-12-20T08:00:00.000Z");
  });

  it("run terminal (ou ausente) apaga o aviso", () => {
    const despachado = agendamento({ status: "dispatched", run_id: "run-1" });
    expect(
      calcularAviso({ agendamento: despachado, run: run({ status: "success" }) }, AGORA),
    ).toBeNull();
    expect(
      calcularAviso({ agendamento: despachado, run: run({ status: "failed" }) }, AGORA),
    ).toBeNull();
    expect(calcularAviso({ agendamento: despachado, run: null }, AGORA)).toBeNull();
  });
});

describe("agendamentoDaTela (o campo `schedule` do admin)", () => {
  const retrato = (parcial: Partial<LinhaDoAgendamento> = {}): RetratoDoAgendamento => ({
    agendamento: agendamento(parcial),
    run: null,
  });

  it("traz versão travada, motivo do adiamento e sem atraso dentro do prazo", () => {
    expect(
      agendamentoDaTela(retrato({ deferred_reason: "compare_failed" }), "1.1.0", AGORA),
    ).toEqual({
      id: "ag-1",
      scheduled_at: "2026-12-20T08:00:00.000Z",
      to_version: "1.1.0",
      status: "scheduled",
      deferred_reason: "compare_failed",
      overdue: false,
      newer_version_available: false,
    });
  });

  it("marca `overdue` só depois da tolerância", () => {
    const horario = Date.parse("2026-12-20T08:00:00.000Z");
    const r = retrato();
    expect(agendamentoDaTela(r, "1.1.0", new Date(horario + ATRASO_TOLERADO_MS))?.overdue).toBe(
      false,
    );
    expect(agendamentoDaTela(r, "1.1.0", new Date(horario + ATRASO_TOLERADO_MS + 1))?.overdue).toBe(
      true,
    );
  });

  it("avisa quando há release mais nova que a versão travada", () => {
    expect(agendamentoDaTela(retrato(), "1.2.0", AGORA)?.newer_version_available).toBe(true);
    expect(agendamentoDaTela(retrato(), "1.0.0", AGORA)?.newer_version_available).toBe(false);
    expect(agendamentoDaTela(retrato(), "", AGORA)?.newer_version_available).toBe(false);
  });

  it("sem retrato, `null`", () => {
    expect(agendamentoDaTela(null, "1.2.0", AGORA)).toBeNull();
  });
});

describe("lerAgendamentoAtivo", () => {
  it("scheduled: devolve sem consultar run", async () => {
    const { db, chamadas } = bancoDeMentira({
      "system_update_schedules.select": [{ data: agendamento() }],
    });
    const retrato = await lerAgendamentoAtivo(db as never, AGORA);
    expect(retrato?.agendamento.id).toBe("ag-1");
    expect(chamadas.some((c) => c.tabela === "system_update_runs")).toBe(false);
  });

  it("dispatched com run em curso: devolve os dois", async () => {
    const { db } = bancoDeMentira({
      "system_update_schedules.select": [
        { data: agendamento({ status: "dispatched", run_id: "r1" }) },
      ],
      "system_update_runs.select": [{ data: run() }],
    });
    const retrato = await lerAgendamentoAtivo(db as never, AGORA);
    expect(retrato?.run?.status).toBe("dispatched");
  });

  it("dispatched com run terminado ou vencido: é história, devolve null", async () => {
    for (const r of [
      run({ status: "success" }),
      run({ dispatched_at: "2026-12-20T01:00:00.000Z" }),
    ]) {
      const { db } = bancoDeMentira({
        "system_update_schedules.select": [
          { data: agendamento({ status: "dispatched", run_id: "r1" }) },
        ],
        "system_update_runs.select": [{ data: r }],
      });
      expect(await lerAgendamentoAtivo(db as never, AGORA)).toBeNull();
    }
  });

  it("lança em erro de leitura (cada chamador decide)", async () => {
    const { db } = bancoDeMentira({
      "system_update_schedules.select": [{ error: { message: "boom" } }],
    });
    await expect(lerAgendamentoAtivo(db as never, AGORA)).rejects.toThrow("boom");
  });
});

describe("avisoDaAtualizacao — memo de 30 s com geração", () => {
  const leituras = (chamadas: Chamada[]) =>
    chamadas.filter((c) => c.tabela === "system_update_schedules").length;

  it("lê o banco uma vez dentro do TTL e de novo depois de invalidar", async () => {
    const { db, chamadas } = bancoDeMentira({
      "system_update_schedules.select": [{ data: agendamento() }, { data: null }],
    });
    mocks.db = db;
    const antes = new Date(Date.parse("2026-12-20T07:00:00.000Z"));
    expect((await avisoDaAtualizacao(antes))?.fase).toBe("agendada");
    expect((await avisoDaAtualizacao(new Date(antes.getTime() + 10_000)))?.fase).toBe("agendada");
    expect(leituras(chamadas)).toBe(1);

    invalidarAvisoDaAtualizacao();
    expect(await avisoDaAtualizacao(new Date(antes.getTime() + 11_000))).toBeNull();
    expect(leituras(chamadas)).toBe(2);
  });

  it("passado o TTL, lê de novo", async () => {
    const { db, chamadas } = bancoDeMentira({
      "system_update_schedules.select": [{ data: agendamento() }, { data: agendamento() }],
    });
    mocks.db = db;
    const t0 = new Date("2026-12-20T07:00:00.000Z");
    await avisoDaAtualizacao(t0);
    await avisoDaAtualizacao(new Date(t0.getTime() + 31_000));
    expect(leituras(chamadas)).toBe(2);
  });

  it("o memo guarda o retrato, não o aviso: o atraso é recalculado com o relógio de agora", async () => {
    const { db, chamadas } = bancoDeMentira({
      "system_update_schedules.select": [{ data: agendamento() }],
    });
    mocks.db = db;
    // O horário é 08:00:00Z e o teto, 30 min depois (08:30:00Z).
    const t0 = new Date("2026-12-20T08:29:50.000Z");
    const tarde = new Date("2026-12-20T08:30:01.000Z");
    expect((await avisoDaAtualizacao(t0))?.fase).toBe("agendada");
    // 11 s depois (dentro do TTL de 30 s): o retrato do memo, o relógio de agora.
    expect(await avisoDaAtualizacao(tarde)).toBeNull();
    // A segunda resposta saiu do memo: UMA só leitura do banco.
    expect(leituras(chamadas)).toBe(1);
  });

  it("falha do banco vira sem aviso, é registrada e NÃO entra no memo", async () => {
    const { db, chamadas } = bancoDeMentira({
      "system_update_schedules.select": [{ error: { message: "queda" } }, { data: agendamento() }],
    });
    mocks.db = db;
    const t0 = new Date("2026-12-20T07:00:00.000Z");
    expect(await avisoDaAtualizacao(t0)).toBeNull();
    expect(mocks.warn).toHaveBeenCalledTimes(1);
    expect((await avisoDaAtualizacao(new Date(t0.getTime() + 1000)))?.fase).toBe("agendada");
    expect(leituras(chamadas)).toBe(2);
  });

  it("uma leitura em voo, iniciada antes da invalidação, não ressuscita o valor antigo", async () => {
    let liberar!: (r: Resposta) => void;
    const lenta = new Promise<Resposta>((resolve) => (liberar = resolve));
    const { db } = bancoDeMentira({ "system_update_schedules.select": [{ data: null }] });
    const original = db.from.bind(db);
    let primeira = true;
    db.from = ((tabela: string) => {
      const q = original(tabela) as Record<string, unknown>;
      if (primeira) {
        primeira = false;
        q.maybeSingle = async () => ({ error: null, ...(await lenta) });
      }
      return q;
    }) as typeof db.from;
    mocks.db = db;

    const t0 = new Date("2026-12-20T07:00:00.000Z");
    const emVoo = avisoDaAtualizacao(t0);
    invalidarAvisoDaAtualizacao(); // um PUT/DELETE aconteceu enquanto a leitura voava
    liberar({ data: agendamento() });
    await emVoo;

    // Nada foi memoizado: a próxima chamada vai ao banco (que agora devolve vazio).
    expect(await avisoDaAtualizacao(new Date(t0.getTime() + 1000))).toBeNull();
  });
});

describe("despacharAgendamentoVencido", () => {
  // Identidade `legacy` (sem `runtime_confirmation`): a versão instalada é a do agente.
  const servidor = (parcial: Record<string, unknown> = {}) => ({
    current_version: "1.0.0",
    latest_version: "1.1.0",
    runtime_confirmation: null,
    agent_last_seen_at: AGORA.toISOString(),
    compare_failed: false,
    ...parcial,
  });
  const vencido = (parcial: Record<string, unknown> = {}) => ({
    id: "ag-1",
    scheduled_at: "2026-12-20T05:00:00.000Z",
    to_version: "1.1.0",
    created_by: "dono",
    deferred_reason: null,
    ...parcial,
  });
  const nomesDeAuditoria = () =>
    mocks.audit.mock.calls.map((c) => (c[0] as { action: string }).action);

  it("sem agendamento vencido: nada acontece, nenhuma função SQL é chamada", async () => {
    const { db, chamadas } = bancoDeMentira();
    expect(await despacharAgendamentoVencido(db as never, servidor(), AGORA)).toEqual({
      resultado: "nenhum",
    });
    expect(chamadas.some((c) => c.op === "rpc")).toBe(false);
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("despacha: chama a função com a versão instalada e audita o pedido com a origem", async () => {
    const { db, chamadas } = bancoDeMentira({
      "system_update_schedules.select": [{ data: vencido() }],
      "rpc.fn_system_update_dispatch_schedule": [
        {
          data: {
            outcome: "dispatched",
            run_id: "run-9",
            schedule_id: "ag-1",
            created_by: "dono",
            to_version: "1.1.0",
          },
        },
      ],
    });
    const r = await despacharAgendamentoVencido(db as never, servidor(), AGORA);
    expect(r).toEqual({ resultado: "despachado", run_id: "run-9", schedule_id: "ag-1" });
    expect(chamadas.find((c) => c.op === "rpc")?.payload).toEqual({ p_from_version: "1.0.0" });
    expect(mocks.audit).toHaveBeenCalledTimes(1);
    expect(mocks.audit.mock.calls[0]?.[0]).toMatchObject({
      action: "system.update_requested",
      actorUserId: "dono",
      resourceType: "system_update_run",
      resourceId: "run-9",
      metadata: {
        from_version: "1.0.0",
        to_version: "1.1.0",
        rollback: false,
        origin: "schedule",
        schedule_id: "ag-1",
      },
    });
  });

  it("a função devolve `none` (outro heartbeat travou a linha): nada a auditar", async () => {
    const { db } = bancoDeMentira({
      "system_update_schedules.select": [{ data: vencido() }],
      "rpc.fn_system_update_dispatch_schedule": [{ data: { outcome: "none" } }],
    });
    expect((await despacharAgendamentoVencido(db as never, servidor(), AGORA)).resultado).toBe(
      "nenhum",
    );
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("a recusa do banco vira adiado, com o motivo que a função devolveu", async () => {
    const { db } = bancoDeMentira({
      "system_update_schedules.select": [{ data: vencido() }],
      "rpc.fn_system_update_dispatch_schedule": [
        { data: { outcome: "deferred", reason: "extension_preparing", schedule_id: "ag-1" } },
      ],
    });
    expect(await despacharAgendamentoVencido(db as never, servidor(), AGORA)).toEqual({
      resultado: "adiado",
      motivo: "extension_preparing",
    });
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("run em curso dentro do prazo adia SEM chamar a função e grava o motivo", async () => {
    const { db, chamadas } = bancoDeMentira({
      "system_update_schedules.select": [{ data: vencido() }],
      "system_update_runs.select": [
        { data: { id: "run-1", dispatched_at: "2026-12-20T05:55:00.000Z", scheduled_for: null } },
      ],
    });
    expect(await despacharAgendamentoVencido(db as never, servidor(), AGORA)).toEqual({
      resultado: "adiado",
      motivo: "run_in_progress",
    });
    expect(chamadas.some((c) => c.op === "rpc")).toBe(false);
    expect(chamadas.find((c) => c.op === "update")?.payload).toMatchObject({
      deferred_reason: "run_in_progress",
    });
  });

  it("o mesmo adiamento no heartbeat seguinte não reescreve a linha", async () => {
    const { db, chamadas } = bancoDeMentira({
      "system_update_schedules.select": [{ data: vencido({ deferred_reason: "run_in_progress" }) }],
      "system_update_runs.select": [
        { data: { id: "run-1", dispatched_at: "2026-12-20T05:55:00.000Z", scheduled_for: null } },
      ],
    });
    await despacharAgendamentoVencido(db as never, servidor(), AGORA);
    expect(chamadas.some((c) => c.op === "update")).toBe(false);
  });

  it("run vencido é fechado como a rota manual o fecha, e o despacho segue", async () => {
    const { db, chamadas } = bancoDeMentira({
      "system_update_schedules.select": [{ data: vencido() }],
      "system_update_runs.select": [
        {
          data: { id: "run-velho", dispatched_at: "2026-12-20T03:00:00.000Z", scheduled_for: null },
        },
      ],
      "rpc.fn_system_update_dispatch_schedule": [
        { data: { outcome: "dispatched", run_id: "run-9", schedule_id: "ag-1", created_by: null } },
      ],
    });
    const r = await despacharAgendamentoVencido(db as never, servidor(), AGORA);
    expect(r.resultado).toBe("despachado");
    const fechamento = chamadas.find((c) => c.tabela === "system_update_runs" && c.op === "update");
    expect(fechamento?.payload).toMatchObject({ status: "failed" });
    // Sem autor (usuário apagado): audita com ator nulo, sem inventar um.
    expect(mocks.audit.mock.calls[0]?.[0]).toMatchObject({ actorUserId: null });
  });

  it("instalação personalizada: dispensa (permanente) e audita a dispensa", async () => {
    const { db, chamadas } = bancoDeMentira({
      "system_update_schedules.select": [{ data: vencido() }],
      "system_update_schedules.update": [{ data: { id: "ag-1" } }],
    });
    const r = await despacharAgendamentoVencido(
      db as never,
      servidor({
        current_version: "1.0.0",
        runtime_confirmation: confirmedRuntime("1.0.0", AGORA.toISOString(), true),
      }),
      AGORA,
    );
    expect(r).toEqual({ resultado: "dispensado", motivo: "customized" });
    expect(chamadas.some((c) => c.op === "rpc")).toBe(false);
    expect(chamadas.find((c) => c.op === "update")?.payload).toMatchObject({
      status: "dismissed",
      reason: "customized",
    });
    expect(nomesDeAuditoria()).toEqual(["system.update_schedule_dismissed"]);
  });

  it("a versão TRAVADA já está instalada: dispensa por already_installed", async () => {
    // A última release é a 1.2.0, mas o agendamento travou a 1.1.0 — que já está no ar.
    const { db } = bancoDeMentira({
      "system_update_schedules.select": [{ data: vencido({ to_version: "1.1.0" }) }],
      "system_update_schedules.update": [{ data: { id: "ag-1" } }],
    });
    const r = await despacharAgendamentoVencido(
      db as never,
      servidor({ current_version: "1.1.0", latest_version: "1.2.0" }),
      AGORA,
    );
    expect(r).toEqual({ resultado: "dispensado", motivo: "already_installed" });
  });

  it("confirmado e sem versão posterior: dispensa por already_installed", async () => {
    const { db } = bancoDeMentira({
      "system_update_schedules.select": [{ data: vencido({ to_version: "1.1.0" }) }],
      "system_update_schedules.update": [{ data: { id: "ag-1" } }],
    });
    const r = await despacharAgendamentoVencido(
      db as never,
      servidor({
        runtime_confirmation: confirmedRuntime("1.1.0", AGORA.toISOString()),
        current_version: "1.1.0",
      }),
      AGORA,
    );
    expect(r).toEqual({ resultado: "dispensado", motivo: "already_installed" });
  });

  it("identidade não confirmada ADIA (transitório) em vez de dispensar", async () => {
    const { db, chamadas } = bancoDeMentira({
      "system_update_schedules.select": [{ data: vencido() }],
    });
    const r = await despacharAgendamentoVencido(
      db as never,
      servidor({ runtime_confirmation: { schema: 1, services: [] } }),
      AGORA,
    );
    expect(r).toEqual({ resultado: "adiado", motivo: "identity_unconfirmed" });
    expect(chamadas.find((c) => c.op === "update")?.payload).toMatchObject({
      deferred_reason: "identity_unconfirmed",
    });
    expect(chamadas.some((c) => c.op === "rpc")).toBe(false);
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("a comparação de versões falhou: adia por compare_failed", async () => {
    const { db } = bancoDeMentira({ "system_update_schedules.select": [{ data: vencido() }] });
    const r = await despacharAgendamentoVencido(
      db as never,
      servidor({ compare_failed: true }),
      AGORA,
    );
    expect(r).toEqual({ resultado: "adiado", motivo: "compare_failed" });
  });

  it("dispensa perdida para outro heartbeat: nada a auditar", async () => {
    const { db } = bancoDeMentira({
      "system_update_schedules.select": [{ data: vencido() }],
      "system_update_schedules.update": [{ data: null }],
    });
    const r = await despacharAgendamentoVencido(
      db as never,
      servidor({ current_version: "1.1.0" }),
      AGORA,
    );
    expect(r.resultado).toBe("nenhum");
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("⭐ TETO de atraso: só procura agendamento entre o horário e o horário + 30 min", async () => {
    const { db, chamadas } = bancoDeMentira();
    await despacharAgendamentoVencido(db as never, servidor(), AGORA);
    const leitura = chamadas.find((c) => c.tabela === "system_update_schedules");
    expect(leitura?.limites).toEqual([
      ["lte", "scheduled_at", "2026-12-20T06:00:00.000Z"],
      ["gte", "scheduled_at", "2026-12-20T05:30:00.000Z"],
    ]);
  });

  it("⭐ toda dispensa do heartbeat audita origin=heartbeat", async () => {
    const { db } = bancoDeMentira({
      "system_update_schedules.select": [{ data: vencido() }],
      "system_update_schedules.update": [{ data: { id: "ag-1" } }],
    });
    await despacharAgendamentoVencido(
      db as never,
      servidor({ runtime_confirmation: confirmedRuntime("1.0.0", AGORA.toISOString(), true) }),
      AGORA,
    );
    expect(mocks.audit.mock.calls[0]?.[0]).toMatchObject({
      action: "system.update_schedule_dismissed",
      metadata: { reason: "customized", origin: "heartbeat" },
    });
  });

  it("⭐ alvo travado MENOR que o instalado (downgrade) é dispensado, mesmo em identidade legacy", async () => {
    // Instalado 1.3.0; o agendamento travou 1.1.0 e a última release é 1.4.0.
    const { db, chamadas } = bancoDeMentira({
      "system_update_schedules.select": [{ data: vencido({ to_version: "1.1.0" }) }],
      "system_update_schedules.update": [{ data: { id: "ag-1" } }],
    });
    const r = await despacharAgendamentoVencido(
      db as never,
      servidor({ current_version: "1.3.0", latest_version: "1.4.0" }),
      AGORA,
    );
    expect(r).toEqual({ resultado: "dispensado", motivo: "already_installed" });
    expect(chamadas.some((c) => c.op === "rpc")).toBe(false);
    expect(mocks.audit.mock.calls[0]?.[0]).toMatchObject({
      action: "system.update_schedule_dismissed",
      metadata: { reason: "already_installed", origin: "heartbeat" },
    });
  });

  it("alvo travado que não dá para comparar com o instalado também não despacha", async () => {
    const { db, chamadas } = bancoDeMentira({
      "system_update_schedules.select": [{ data: vencido() }],
      "system_update_schedules.update": [{ data: { id: "ag-1" } }],
    });
    const r = await despacharAgendamentoVencido(
      db as never,
      servidor({ current_version: "dev-build", latest_version: "1.1.0" }),
      AGORA,
    );
    expect(r).toEqual({ resultado: "dispensado", motivo: "already_installed" });
    expect(chamadas.some((c) => c.op === "rpc")).toBe(false);
  });

  it("⭐ a função dispensa o autor revogado: o TS só audita, com origin=heartbeat", async () => {
    const { db, chamadas } = bancoDeMentira({
      "system_update_schedules.select": [{ data: vencido() }],
      "rpc.fn_system_update_dispatch_schedule": [
        { data: { outcome: "dismissed", reason: "author_revoked", schedule_id: "ag-1" } },
      ],
    });
    const r = await despacharAgendamentoVencido(db as never, servidor(), AGORA);
    expect(r).toEqual({ resultado: "dispensado", motivo: "author_revoked" });
    // A linha já foi gravada pela função SQL: o TS não faz update nenhum.
    expect(chamadas.some((c) => c.op === "update")).toBe(false);
    expect(mocks.audit).toHaveBeenCalledTimes(1);
    expect(mocks.audit.mock.calls[0]?.[0]).toMatchObject({
      action: "system.update_schedule_dismissed",
      resourceId: "ag-1",
      metadata: { reason: "author_revoked", origin: "heartbeat" },
    });
  });

  it("o erro de banco preserva o `code` do Postgres (42P01 = migration ainda não rodou)", async () => {
    const { db } = bancoDeMentira({
      "system_update_schedules.select": [
        { error: { message: "relation does not exist", code: "42P01" } },
      ],
    });
    await expect(despacharAgendamentoVencido(db as never, servidor(), AGORA)).rejects.toMatchObject(
      {
        code: "42P01",
      },
    );
  });

  it("erro de leitura ou da função SQL lança (o heartbeat captura e segue)", async () => {
    const leitura = bancoDeMentira({
      "system_update_schedules.select": [{ error: { message: "x" } }],
    });
    await expect(
      despacharAgendamentoVencido(leitura.db as never, servidor(), AGORA),
    ).rejects.toThrow("x");

    const funcao = bancoDeMentira({
      "system_update_schedules.select": [{ data: vencido() }],
      "rpc.fn_system_update_dispatch_schedule": [{ error: { message: "rpc caiu" } }],
    });
    await expect(
      despacharAgendamentoVencido(funcao.db as never, servidor(), AGORA),
    ).rejects.toThrow("rpc caiu");
  });
});

describe("runVeioDeAgendamento", () => {
  it("true quando há agendamento com aquele run_id", async () => {
    const { db } = bancoDeMentira({ "system_update_schedules.select": [{ data: { id: "ag-1" } }] });
    expect(await runVeioDeAgendamento(db as never, "run-1")).toBe(true);
  });
  it("false quando não há, e false (conservador) quando a leitura falha", async () => {
    expect(await runVeioDeAgendamento(bancoDeMentira().db as never, "run-1")).toBe(false);
    const { db } = bancoDeMentira({
      "system_update_schedules.select": [{ error: { message: "x" } }],
    });
    expect(await runVeioDeAgendamento(db as never, "run-1")).toBe(false);
    expect(mocks.warn).toHaveBeenCalled();
  });
});
