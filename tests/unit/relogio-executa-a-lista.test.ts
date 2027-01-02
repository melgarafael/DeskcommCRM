/** O relógio HTTP faz o que `TAREFAS_DO_RELOGIO` diz, e a tarefa dos Trabalhadores só existe com o módulo. */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const SEGREDO = vi.hoisted(() => "segredo-ficticio-de-teste-com-32-caracteres");
const m = vi.hoisted(() => ({ ligado: false, passo: vi.fn(), rpc: vi.fn(), audit: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", async (original) => {
  const real = await original<{ env: object }>();
  return { ...real, env: { ...real.env, INTERNAL_CRON_SECRET: SEGREDO, INTERNAL_SECRET: SEGREDO } };
});
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/audit", () => ({ audit: m.audit }));
// Banco sem rotinas ativas nem contas ligadas: o que interessa é quem o relógio chama.
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc: m.rpc,
    from: () => {
      const consulta: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => ok({ data: [], error: null }) };
      for (const metodo of ["select", "eq", "neq", "in", "order", "limit"]) consulta[metodo] = () => consulta;
      return consulta;
    },
  }),
}));
vi.mock("@/app/api/v1/cron/recover-stuck-messages/route", () => ({ recoverStuckMessages: async () => ({ failed: 0 }) }));
vi.mock("@/lib/event-log/drain", () => ({ drainEventLog: async () => ({ done: 0, failed: 0, dead: 0 }) }));
vi.mock("@/lib/event-log/register-handlers", () => ({ ensureHandlersRegistered: () => undefined }));
vi.mock("@/lib/followup/engine", () => ({
  createSupabaseAdminClient: () => ({}),
  runFollowupTick: async () => ({}),
  aplicarRespostaInbound: async () => undefined,
}));
vi.mock("@/lib/followup/silence-sweep", () => ({ createSupabaseSilenceSweepDb: () => ({}), runSilenceSweep: async () => ({}) }));
vi.mock("@/lib/followup/atendimento", () => ({ encerrarRoteirosVencidos: async () => 0 }));
vi.mock("@/lib/followup/enviar-texto-fixo", () => ({ enviarTextoFixoPendente: async () => 0 }));
vi.mock("@/lib/routing/worker", () => ({ runRoutingWorker: async () => ({}) }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: async (_: unknown, modulo: string) => modulo === "trabalhadores" && m.ligado }));
vi.mock("@/lib/organizacao/operante", async (original) => ({
  ...(await original<object>()),
  idsDeOrgsParadas: async () => ["empresa-parada"],
}));
vi.mock("@/lib/trabalhadores/relogio-encaixes", () => ({ DETECTORES: {}, PASSOS_LIGADOS: [{ nome: "ensaios", rodar: m.passo }] }));

import { POST as agendador } from "@/app/api/v1/cron/trabalhadores-relogio/route";
import { POST as relogioHttp } from "@/app/api/v1/system/relogio/tick/route";
import { TAREFAS_DO_RELOGIO } from "@/lib/relogio/tarefas";

const ids = TAREFAS_DO_RELOGIO.map((t) => t.id as string);

const pedido = () =>
  new NextRequest("http://localhost/relogio", { method: "POST", headers: { authorization: `Bearer ${SEGREDO}` } });

async function bater() {
  const resposta = await relogioHttp(pedido());
  expect(resposta.status).toBe(200);
  const { data } = (await resposta.json()) as {
    data: { mexeu: boolean; tarefas: Array<{ id: string; ok: boolean; detalhe?: string }> };
  };
  return data;
}

beforeEach(() => {
  vi.clearAllMocks();
  m.ligado = true;
  m.rpc.mockImplementation(async (nome: string) => ({ data: nome === "fn_trabalhadores_varrer" ? 0 : {}, error: null }));
  m.passo.mockResolvedValue(0);
});

describe("batida do relógio HTTP", () => {
  it("com o módulo instalado, executa exatamente a lista e deixa de fora a empresa parada", async () => {
    const r = await bater();
    expect(r.tarefas.map((t) => t.id)).toEqual(ids);
    expect(r.tarefas.filter((t) => !t.ok)).toEqual([]);
    expect(m.rpc).toHaveBeenCalledWith("fn_trabalhadores_agendar", { p_fora: ["empresa-parada"] });
    expect(m.passo).toHaveBeenCalledWith(expect.anything(), ["empresa-parada"], expect.any(String));
    expect(r.mexeu).toBe(false);
  });

  it("sem o módulo, a batida é a de sempre", async () => {
    m.ligado = false;
    const r = await bater();
    expect(r.tarefas.map((t) => t.id)).toEqual(ids.filter((id) => id !== "trabalhadores-relogio"));
    expect(m.rpc).not.toHaveBeenCalled();
    expect(m.passo).not.toHaveBeenCalled();
  });

  it("o que mexeu conta, mesmo quando um passo falha, e a falha aparece", async () => {
    m.rpc.mockImplementation(async (nome: string) => ({ data: nome === "fn_trabalhadores_varrer" ? 2 : {}, error: null }));
    m.passo.mockRejectedValue(new Error("fictício"));
    const r = await bater();
    expect(r.mexeu).toBe(true);
    expect(r.tarefas.at(-1)).toMatchObject({ id: "trabalhadores-relogio", ok: false, detalhe: expect.stringContaining("ensaios") });
  });
});

describe("a rota do agendador bate o mesmo relógio", () => {
  it("com o módulo, deixa de fora a empresa parada; sem ele, sai na primeira pergunta", async () => {
    m.passo.mockResolvedValue(3);
    const feita = await agendador(pedido());
    expect((await feita.json()).data).toEqual({ feitos: { silencio: 0, varrer: 0, contas: 0, agendar: 0, detectar: 0, ensaios: 3 } });
    expect(m.rpc).toHaveBeenCalledWith("fn_trabalhadores_agendar", { p_fora: ["empresa-parada"] });
    expect(m.audit).toHaveBeenCalledTimes(1);

    vi.clearAllMocks();
    m.ligado = false;
    const pulada = await agendador(pedido());
    expect((await pulada.json()).data).toEqual({ pulado: "modulo_desligado" });
    expect(m.rpc).not.toHaveBeenCalled();
    expect(m.audit).not.toHaveBeenCalled();
  });
});
