import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { confirmedRuntime } from "@/tests/helpers/runtime-confirmation";

type Resposta = { data?: unknown; error?: { code?: string; message: string } | null };

const mocks = vi.hoisted(() => ({
  audit: vi.fn(),
  invalidar: vi.fn(),
  suporte: vi.fn(async (): Promise<Response | null> => null),
  usuario: vi.fn(async (): Promise<{ id: string; is_platform_admin: boolean } | null> => ({
    id: "dono",
    is_platform_admin: true,
  })),
  escrita: vi.fn(async () => ({
    user: { id: "dono" },
    platformAdmin: { user_id: "dono", scope: "full", mfa_required: false },
  })),
  respostas: {} as Record<
    string,
    Array<{ data?: unknown; error?: { code?: string; message: string } | null }>
  >,
  chamadas: [] as Array<{ tabela: string; op: string; payload?: unknown }>,
}));

vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: mocks.suporte }));
vi.mock("@/lib/auth/server", () => ({
  loadAuthUser: mocks.usuario,
  mfaEmDivida: async () => false,
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/auth/requirePlatformAdmin", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/requirePlatformAdmin")>()),
  requirePlatformAdminEscrita: mocks.escrita,
}));
vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));
vi.mock("@/lib/system/agendamento", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/system/agendamento")>()),
  invalidarAvisoDaAtualizacao: mocks.invalidar,
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from(tabela: string) {
      let op = "select";
      const q: Record<string, unknown> = {};
      for (const nome of ["select", "eq", "order", "limit"]) q[nome] = () => q;
      q.update = (payload: unknown) => {
        op = "update";
        mocks.chamadas.push({ tabela, op, payload });
        return q;
      };
      q.insert = (payload: unknown) => {
        op = "insert";
        mocks.chamadas.push({ tabela, op, payload });
        return q;
      };
      const resolver = () => {
        if (op === "select") mocks.chamadas.push({ tabela, op });
        const fila = mocks.respostas[`${tabela}.${op}`] ?? [];
        return { data: null, error: null, ...(fila.length > 0 ? fila.shift()! : {}) };
      };
      q.maybeSingle = async () => resolver();
      q.single = async () => resolver();
      return q;
    },
  }),
}));

import { DELETE, PUT } from "./route";

const AGORA = new Date();
const emHoras = (h: number) => new Date(AGORA.getTime() + h * 3_600_000);
const url = "http://localhost/api/v1/system/update/schedule";
const put = (corpo: unknown) =>
  PUT(
    new NextRequest(url, {
      method: "PUT",
      body: typeof corpo === "string" ? corpo : JSON.stringify(corpo),
    }),
  );
const del = () => DELETE(new NextRequest(url, { method: "DELETE" }));

const ROW = { id: "ag-1", scheduled_at: "2026-12-30T03:00:00.000Z", to_version: "1.1.0" };
const servidorApto: Resposta = {
  data: { current_version: "1.0.0", latest_version: "1.1.0", compare_failed: false },
};
const mudancasNaTabela = (op: string, tabela = "system_update_schedules") =>
  mocks.chamadas.filter((c) => c.tabela === tabela && c.op === op);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.respostas = { "system_version.select": [structuredClone(servidorApto) as Resposta] };
  mocks.chamadas = [];
  mocks.suporte.mockResolvedValue(null);
  mocks.usuario.mockResolvedValue({ id: "dono", is_platform_admin: true });
});

describe("autorização (PUT e DELETE)", () => {
  it.each([
    ["PUT", () => put({ scheduled_at: emHoras(2).toISOString() })],
    ["DELETE", () => del()],
  ])("%s sem sessão: 401 unauthenticated, nada gravado", async (_nome, chamar) => {
    mocks.usuario.mockResolvedValueOnce(null);
    const res = await chamar();
    expect(res.status).toBe(401);
    expect((await res.json()).error.code).toBe("unauthenticated");
    expect(mocks.chamadas).toHaveLength(0);
  });

  it.each([
    ["PUT", () => put({ scheduled_at: emHoras(2).toISOString() })],
    ["DELETE", () => del()],
  ])(
    "%s em sessão de suporte somente leitura: a guarda de efeito responde",
    async (_nome, chamar) => {
      mocks.suporte.mockResolvedValueOnce(new Response(null, { status: 403 }));
      const res = await chamar();
      expect(res.status).toBe(403);
      expect(mocks.escrita).not.toHaveBeenCalled();
      expect(mocks.chamadas).toHaveLength(0);
    },
  );

  it.each([
    ["PUT", () => put({ scheduled_at: emHoras(2).toISOString() })],
    ["DELETE", () => del()],
  ])("%s com dívida de MFA: 403 mfa_required, nada gravado", async (_nome, chamar) => {
    const { EscritaDePlatformAdminNegada } = await import("@/lib/auth/requirePlatformAdmin");
    mocks.escrita.mockRejectedValueOnce(new EscritaDePlatformAdminNegada("mfa_required"));
    const res = await chamar();
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("mfa_required");
    expect(mocks.chamadas).toHaveLength(0);
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("quem não é dono do servidor: 403 forbidden", async () => {
    mocks.escrita.mockRejectedValueOnce(new Error("não é platform admin"));
    const res = await put({ scheduled_at: emHoras(2).toISOString() });
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("forbidden");
  });

  it("escopo somente leitura: 403 forbidden_scope", async () => {
    const { EscritaDePlatformAdminNegada } = await import("@/lib/auth/requirePlatformAdmin");
    mocks.escrita.mockRejectedValueOnce(new EscritaDePlatformAdminNegada("forbidden_scope"));
    const res = await del();
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("forbidden_scope");
  });
});

describe("PUT — validação do corpo e do prazo", () => {
  it.each([
    ["corpo ausente", ""],
    ["JSON inválido", "{"],
    ["sem scheduled_at", {}],
    ["data sem offset", { scheduled_at: "2027-01-10T03:00:00" }],
    ["texto que não é data", { scheduled_at: "amanhã" }],
    ["campo a mais (.strict)", { scheduled_at: emHoras(2).toISOString(), to_version: "9.9.9" }],
  ])("%s: 422 validation_failed e nada gravado", async (_nome, corpo) => {
    const res = await put(corpo);
    expect(res.status).toBe(422);
    expect((await res.json()).error.code).toBe("validation_failed");
    expect(mocks.chamadas).toHaveLength(0);
  });

  it("menos de 30 minutos: 422", async () => {
    const res = await put({ scheduled_at: new Date(AGORA.getTime() + 20 * 60_000).toISOString() });
    expect(res.status).toBe(422);
    expect((await res.json()).error.message).toMatch(/30 minutos/);
  });

  it("mais de 30 dias: 422", async () => {
    const res = await put({ scheduled_at: emHoras(24 * 31).toISOString() });
    expect(res.status).toBe(422);
    expect((await res.json()).error.message).toMatch(/30 dias/);
  });

  // As bordas na ROTA (o unitário de `recusaDoHorario` cobre o milissegundo exato). A folga de
  // 30 s absorve o tempo entre `AGORA` e o relógio da rota.
  it.each([
    ["29 min 30 s (recusa)", -30_000 + 30 * 60_000, 422],
    ["30 min 30 s (aceita)", 30_000 + 30 * 60_000, 200],
    ["30 dias menos 30 s (aceita)", 30 * 24 * 3_600_000 - 30_000, 200],
    ["30 dias mais 30 s (recusa)", 30 * 24 * 3_600_000 + 30_000, 422],
    ["no passado (recusa)", -3_600_000, 422],
  ])("borda do prazo — %s", async (_nome, deslocamentoMs, esperado) => {
    mocks.respostas["system_update_schedules.insert"] = [{ data: ROW }];
    const res = await put({ scheduled_at: new Date(Date.now() + deslocamentoMs).toISOString() });
    expect(res.status).toBe(esperado);
    if (esperado === 422) {
      expect((await res.json()).error.code).toBe("validation_failed");
      // Recusado ANTES de tocar no banco.
      expect(mocks.chamadas).toHaveLength(0);
    } else {
      expect(mudancasNaTabela("insert")).toHaveLength(1);
    }
  });

  it("aceita o offset de fuso e grava em UTC", async () => {
    const alvo = emHoras(5);
    const comOffset = alvo.toISOString().replace("Z", "+00:00");
    mocks.respostas["system_update_schedules.insert"] = [
      { data: { ...ROW, scheduled_at: alvo.toISOString() } },
    ];
    const res = await put({ scheduled_at: comOffset });
    expect(res.status).toBe(200);
    expect(mudancasNaTabela("insert")[0]?.payload).toMatchObject({
      scheduled_at: alvo.toISOString(),
    });
  });
});

describe("PUT — estado do servidor (409)", () => {
  const corpo = () => ({ scheduled_at: emHoras(2).toISOString() });

  it("sem versão nova: 409 state_conflict", async () => {
    mocks.respostas["system_version.select"] = [
      { data: { current_version: "1.1.0", latest_version: "1.1.0" } },
    ];
    const res = await put(corpo());
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("state_conflict");
    expect(mudancasNaTabela("insert")).toHaveLength(0);
  });

  it("⭐ identidade legacy com a versão instalada em SHA: 409, a mesma regra do despacho", async () => {
    // Sem `runtime_confirmation` a identidade é `legacy`, que a elegibilidade não
    // compara: o PUT aceitaria o que o heartbeat descartaria como `alvo_nao_mais_novo`.
    mocks.respostas["system_version.select"] = [
      {
        data: {
          current_version: "3f2a9c1d8b7e",
          latest_version: "1.1.0",
          compare_failed: false,
        },
      },
    ];
    const res = await put(corpo());
    expect(res.status).toBe(409);
    const erro = (await res.json()).error;
    expect(erro.code).toBe("state_conflict");
    expect(erro.message).toBe("Não há atualização posterior confirmada para esta instalação.");
    expect(mudancasNaTabela("insert")).toHaveLength(0);
    expect(mudancasNaTabela("update")).toHaveLength(0);
  });

  it("instalação personalizada: 409", async () => {
    mocks.respostas["system_version.select"] = [
      {
        data: {
          current_version: "1.0.0",
          latest_version: "1.1.0",
          agent_last_seen_at: new Date().toISOString(),
          runtime_confirmation: confirmedRuntime("1.0.0", new Date().toISOString(), true),
        },
      },
    ];
    const res = await put(corpo());
    expect(res.status).toBe(409);
    expect((await res.json()).error.message).toMatch(/personalizada/);
  });

  it("identidade não confirmada: 409", async () => {
    mocks.respostas["system_version.select"] = [
      {
        data: {
          current_version: "1.0.0",
          latest_version: "1.1.0",
          agent_last_seen_at: new Date().toISOString(),
          runtime_confirmation: { schema: 1, services: [] },
        },
      },
    ];
    const res = await put(corpo());
    expect(res.status).toBe(409);
    expect((await res.json()).error.message).toMatch(/ainda não foi confirmada/);
  });

  it("atualização em andamento (run dispatched dentro do prazo): 409", async () => {
    mocks.respostas["system_update_runs.select"] = [
      { data: { dispatched_at: new Date().toISOString(), scheduled_for: null } },
    ];
    const res = await put(corpo());
    expect(res.status).toBe(409);
    expect((await res.json()).error.message).toMatch(/em andamento/);
    expect(mudancasNaTabela("insert")).toHaveLength(0);
  });

  it("run vencido (agente que não reportou) NÃO bloqueia o agendamento", async () => {
    mocks.respostas["system_update_runs.select"] = [
      {
        data: {
          dispatched_at: new Date(Date.now() - 3_600_000).toISOString(),
          scheduled_for: null,
        },
      },
    ];
    mocks.respostas["system_update_schedules.insert"] = [{ data: ROW }];
    expect((await put(corpo())).status).toBe(200);
  });

  it("falha ao ler system_version: 500, nada gravado", async () => {
    mocks.respostas["system_version.select"] = [{ error: { message: "queda" } }];
    const res = await put(corpo());
    expect(res.status).toBe(500);
    expect(mudancasNaTabela("insert")).toHaveLength(0);
  });
});

describe("PUT — agendar, reagendar e disputar", () => {
  const alvo = emHoras(3);
  const corpo = () => ({ scheduled_at: alvo.toISOString() });

  it("agenda do zero: trava a última release, grava o autor, audita e invalida o aviso", async () => {
    mocks.respostas["system_update_schedules.insert"] = [
      { data: { id: "ag-1", scheduled_at: alvo.toISOString(), to_version: "1.1.0" } },
    ];
    const res = await put(corpo());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      data: { id: "ag-1", scheduled_at: alvo.toISOString(), to_version: "1.1.0" },
    });
    expect(mudancasNaTabela("insert")[0]?.payload).toEqual({
      scheduled_at: alvo.toISOString(),
      to_version: "1.1.0",
      created_by: "dono",
    });
    expect(mocks.audit).toHaveBeenCalledTimes(1);
    expect(mocks.audit.mock.calls[0]?.[0]).toMatchObject({
      action: "system.update_scheduled",
      actorUserId: "dono",
      resourceType: "system_update_schedule",
      resourceId: "ag-1",
      metadata: { to_version: "1.1.0", rescheduled: false },
    });
    expect(mocks.invalidar).toHaveBeenCalledTimes(1);
  });

  it("agendar de novo troca só o horário: não insere, mantém a versão travada e limpa o adiamento", async () => {
    // A release de hoje é a 1.2.0, mas o agendamento existente travou a 1.1.0.
    mocks.respostas["system_version.select"] = [
      { data: { current_version: "1.0.0", latest_version: "1.2.0" } },
    ];
    mocks.respostas["system_update_schedules.select"] = [
      { data: { id: "ag-1", scheduled_at: "2026-12-30T03:00:00.000Z", to_version: "1.1.0" } },
    ];
    mocks.respostas["system_update_schedules.update"] = [
      { data: { id: "ag-1", scheduled_at: alvo.toISOString(), to_version: "1.1.0" } },
    ];
    const res = await put(corpo());
    expect(res.status).toBe(200);
    expect((await res.json()).data.to_version).toBe("1.1.0");
    expect(mudancasNaTabela("insert")).toHaveLength(0);
    expect(mudancasNaTabela("update")[0]?.payload).toEqual({
      scheduled_at: alvo.toISOString(),
      // Remarcar transfere a autoria a quem remarcou (a auditoria guarda o ator).
      created_by: "dono",
      deferred_reason: null,
      deferred_at: null,
    });
    expect(mocks.audit.mock.calls[0]?.[0]).toMatchObject({
      metadata: { rescheduled: true, to_version: "1.1.0" },
    });
  });

  it("dois PUT simultâneos: o INSERT perdedor (23505) vira troca de horário da linha do vencedor", async () => {
    mocks.respostas["system_update_schedules.insert"] = [
      { error: { code: "23505", message: "duplicate key value" } },
    ];
    // 1º update (antes do insert): nada; 2º update (depois do 23505): acha a linha.
    mocks.respostas["system_update_schedules.update"] = [
      { data: null },
      { data: { id: "ag-9", scheduled_at: alvo.toISOString(), to_version: "1.1.0" } },
    ];
    const res = await put(corpo());
    expect(res.status).toBe(200);
    expect((await res.json()).data.id).toBe("ag-9");
  });

  it("⭐ havia agendamento na leitura e o UPDATE não pegou linha (despachado no meio): 409 e NENHUM INSERT", async () => {
    mocks.respostas["system_update_schedules.select"] = [
      { data: { id: "ag-1", scheduled_at: "2026-12-30T03:00:00.000Z", to_version: "1.1.0" } },
    ];
    mocks.respostas["system_update_schedules.update"] = [{ data: null }];
    const res = await put(corpo());
    expect(res.status).toBe(409);
    const corpoDaResposta = await res.json();
    expect(corpoDaResposta.error.code).toBe("state_conflict");
    expect(corpoDaResposta.error.message).toBe(
      "O agendamento mudou enquanto você o editava. Recarregue a página e tente de novo.",
    );
    expect(mudancasNaTabela("insert")).toHaveLength(0);
    expect(mocks.audit).not.toHaveBeenCalled();
    expect(mocks.invalidar).not.toHaveBeenCalled();
  });

  it("sem agendamento na leitura, o UPDATE vazio é seguido do INSERT (agendar do zero)", async () => {
    mocks.respostas["system_update_schedules.update"] = [{ data: null }];
    mocks.respostas["system_update_schedules.insert"] = [
      { data: { id: "ag-1", scheduled_at: alvo.toISOString(), to_version: "1.1.0" } },
    ];
    const res = await put(corpo());
    expect(res.status).toBe(200);
    expect(mudancasNaTabela("insert")).toHaveLength(1);
  });

  it("dois PUT simultâneos e a linha do vencedor despachada antes do 2º UPDATE: 409, sem auditoria", async () => {
    mocks.respostas["system_update_schedules.insert"] = [
      { error: { code: "23505", message: "duplicate key value" } },
    ];
    mocks.respostas["system_update_schedules.update"] = [{ data: null }, { data: null }];
    const res = await put(corpo());
    expect(res.status).toBe(409);
    expect(mocks.audit).not.toHaveBeenCalled();
    expect(mocks.invalidar).not.toHaveBeenCalled();
  });

  it("erro de banco na gravação: 500", async () => {
    mocks.respostas["system_update_schedules.insert"] = [
      { error: { code: "08006", message: "caiu" } },
    ];
    const res = await put(corpo());
    expect(res.status).toBe(500);
    expect(mocks.audit).not.toHaveBeenCalled();
  });
});

describe("DELETE", () => {
  it("cancela o pendente: grava quem cancelou, audita e invalida o aviso", async () => {
    mocks.respostas["system_update_schedules.update"] = [
      { data: { id: "ag-1", scheduled_at: "2026-12-20T08:00:00.000Z", to_version: "1.1.0" } },
    ];
    const res = await del();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { cancelled: true } });
    expect(mudancasNaTabela("update")[0]?.payload).toMatchObject({
      status: "cancelled",
      cancelled_by: "dono",
    });
    expect(mocks.audit.mock.calls[0]?.[0]).toMatchObject({
      action: "system.update_schedule_cancelled",
      actorUserId: "dono",
      resourceId: "ag-1",
    });
    expect(mocks.invalidar).toHaveBeenCalledTimes(1);
  });

  it("é idempotente: sem nada a cancelar, 200 `cancelled: false`, sem auditoria", async () => {
    const res = await del();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { cancelled: false } });
    expect(mocks.audit).not.toHaveBeenCalled();
    expect(mocks.invalidar).not.toHaveBeenCalled();
  });

  it("já despachado e a atualização em curso: 409, e não diz que cancelou", async () => {
    mocks.respostas["system_update_schedules.select"] = [{ data: { run_id: "run-1" } }];
    mocks.respostas["system_update_runs.select"] = [
      { data: { dispatched_at: new Date().toISOString(), scheduled_for: null } },
    ];
    const res = await del();
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("state_conflict");
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("despachado há muito, com o run já terminado: é história, 200 idempotente", async () => {
    mocks.respostas["system_update_schedules.select"] = [{ data: { run_id: "run-1" } }];
    mocks.respostas["system_update_runs.select"] = [{ data: null }];
    const res = await del();
    expect(res.status).toBe(200);
    expect((await res.json()).data.cancelled).toBe(false);
  });

  it("erro de banco no cancelamento: 500", async () => {
    mocks.respostas["system_update_schedules.update"] = [{ error: { message: "caiu" } }];
    expect((await del()).status).toBe(500);
  });
});
