import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * O aviso é lido por QUALQUER usuário autenticado de QUALQUER organização.
 *
 * `route.test.ts` mocka `avisoDaAtualizacao`, então ali o corte dos campos é só
 * uma suposição. Este arquivo deixa o código REAL (`avisoDaAtualizacao`,
 * `calcularAviso`, `lerAgendamentoAtivo`) rodar sobre linhas de banco CHEIAS —
 * com versão-alvo, autor, run e motivo de adiamento — e confere o que sai pela
 * rota. Se alguém acrescentar um campo ao aviso, o teste cai.
 */

const SEGREDOS = {
  id: "c0ffee00-0000-4000-8000-00000000a001",
  to_version: "9.8.7-sintetica",
  created_by: "c0ffee00-0000-4000-8000-00000000b002",
  run_id: "c0ffee00-0000-4000-8000-00000000c003",
  deferred_reason: "extension_preparing",
};

const banco = vi.hoisted(() => ({
  agendamento: null as Record<string, unknown> | null,
  run: null as Record<string, unknown> | null,
}));

vi.mock("@/lib/auth/server", () => ({
  loadAuthUser: async () => ({ id: "atendente-de-outra-org", is_platform_admin: false }),
}));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from(tabela: string) {
      const q: Record<string, unknown> = {};
      for (const nome of ["select", "in", "eq", "order", "limit"]) q[nome] = () => q;
      q.maybeSingle = async () => ({
        data: tabela === "system_update_schedules" ? banco.agendamento : banco.run,
        error: null,
      });
      return q;
    },
  }),
}));

import { invalidarAvisoDaAtualizacao } from "@/lib/system/agendamento";

import { GET } from "./route";

const chamar = () => GET(new NextRequest("http://localhost/api/v1/system/update/notice"));

const emUmaHora = () => new Date(Date.now() + 3_600_000).toISOString();

beforeEach(() => {
  invalidarAvisoDaAtualizacao();
  banco.agendamento = null;
  banco.run = null;
});

function conferirSemVazamento(corpo: unknown) {
  const texto = JSON.stringify(corpo);
  for (const valor of Object.values(SEGREDOS)) expect(texto).not.toContain(valor);
  for (const chave of [
    "to_version",
    "created_by",
    "cancelled_by",
    "deferred",
    "run_id",
    "log_tail",
  ]) {
    expect(texto).not.toContain(chave);
  }
}

describe("GET /api/v1/system/update/notice — o que sai de uma linha de banco cheia", () => {
  it("fase agendada: só `inicio_previsto` e `fase`, nada de versão, autor, run ou motivo", async () => {
    const inicio = emUmaHora();
    banco.agendamento = {
      ...SEGREDOS,
      status: "scheduled",
      scheduled_at: inicio,
      created_at: new Date().toISOString(),
    };
    const res = await chamar();
    expect(res.status).toBe(200);
    const corpo = await res.json();
    expect(corpo).toEqual({ data: { aviso: { inicio_previsto: inicio, fase: "agendada" } } });
    expect(Object.keys(corpo.data.aviso).sort()).toEqual(["fase", "inicio_previsto"]);
    conferirSemVazamento(corpo);
  });

  it("fase em andamento (despachado, run em curso): o mesmo corte", async () => {
    const inicio = new Date(Date.now() - 60_000).toISOString();
    banco.agendamento = {
      ...SEGREDOS,
      status: "dispatched",
      scheduled_at: inicio,
      created_at: new Date().toISOString(),
    };
    banco.run = {
      status: "dispatched",
      dispatched_at: new Date().toISOString(),
      scheduled_for: null,
      log_tail: "linha do log com 9.8.7-sintetica dentro",
    };
    const corpo = await (await chamar()).json();
    expect(corpo).toEqual({ data: { aviso: { inicio_previsto: inicio, fase: "em_andamento" } } });
    conferirSemVazamento(corpo);
  });

  it("cabeçalho: nunca guardado em cache por proxy ou navegador", async () => {
    expect((await chamar()).headers.get("cache-control")).toBe("private, no-store");
  });

  it("agendamento cancelado ou sem linha: `aviso` null", async () => {
    banco.agendamento = null;
    expect((await (await chamar()).json()).data).toEqual({ aviso: null });
  });

  it("run terminal depois do despacho: o aviso some", async () => {
    banco.agendamento = {
      ...SEGREDOS,
      status: "dispatched",
      scheduled_at: new Date(Date.now() - 60_000).toISOString(),
      created_at: new Date().toISOString(),
    };
    banco.run = {
      status: "succeeded",
      dispatched_at: new Date().toISOString(),
      scheduled_for: null,
      log_tail: null,
    };
    expect((await (await chamar()).json()).data).toEqual({ aviso: null });
  });
});
