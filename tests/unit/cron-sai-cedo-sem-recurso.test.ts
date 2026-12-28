/**
 * CADA ROTA DE MINUTO SAI CEDO QUANDO O RECURSO ESTÁ DESLIGADO (#3694) — e
 * volta a rodar assim que ele liga.
 *
 * Um caso por rota, dois lados cada:
 *
 *   desligado → ZERO consulta ao PostgREST (é o defeito da issue: seis
 *               consultas por minuto, todas vazias);
 *   ligado    → a rodada de verdade roda (o gate não pode calar quem tem
 *               trabalho — esse é o erro que seria pior que a consulta vazia).
 *
 * O portão é o REAL (`lib/cron/piso-ocioso.ts`), semeado com `semearRetrato` —
 * mock de módulo vaza entre arquivos da suíte. O que se mede é a decisão da
 * ROTA; o relógio, o cache e a invalidação estão em `lib/cron/piso-ocioso.test.ts`.
 *
 * `campaign-worker` e `historico-import` NÃO estão aqui: os dois ficaram com o
 * piso ocioso do #3731, que já cobria esses recursos quando este ramo foi
 * mesclado com a main. Quem mede essas duas rotas é
 * `tests/unit/piso-ocioso-dos-crons.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { esquecerRetrato, RECURSOS_DO_CRON, type RecursoDoCron, semearRetrato } from "@/lib/cron/piso-ocioso";

const estado = vi.hoisted(() => ({
  /** Toda tabela tocada por `from()` — a prova de "não tocou o PostgREST". */
  consultas: {} as Record<string, number>,
  rpcs: [] as string[],
  rodada: 0,
}));

function cadeia(tabela: string, dados: unknown[] = []): Record<string, unknown> {
  estado.consultas[tabela] = (estado.consultas[tabela] ?? 0) + 1;
  const resposta = { data: dados, error: null };
  const passo: Record<string, unknown> = {};
  for (const verbo of ["select", "eq", "neq", "in", "is", "lt", "lte", "gt", "gte", "like", "order", "limit", "update", "delete"]) {
    // A cadeia carrega o DADO consigo: o `.in("chave", …)` do `platform_config`
    // precisa ver a linha que o `from()` entregou, senão o módulo leria vazio.
    passo[verbo] = () => cadeia(tabela, dados);
  }
  passo.maybeSingle = async () => ({ data: null, error: null });
  passo.single = async () => ({ data: null, error: null });
  passo.insert = async () => ({ data: null, error: null });
  passo.upsert = async () => ({ data: null, error: null });
  // Cadeia "aguardável": qualquer `await` sobre ela resolve com o vazio.
  passo.then = (resolve: (v: unknown) => unknown) => Promise.resolve(resposta).then(resolve);
  return passo;
}

const clienteFalso = {
  from: (tabela: string) =>
    // #4871: a batida da `proposta-travada` pergunta o módulo `propostas` antes de
    // varrer. Este arquivo mede o PISO ocioso, não o módulo: a instalação aqui está
    // com o módulo LIGADO, senão a rodada sairia antes da varredura e o caso
    // "ligado: varre as propostas" mediria a saída do módulo, não a do portão.
    tabela === "platform_config"
      ? cadeia(tabela, [{ chave: "MODULO_PROPOSTAS", valor: "ligado" }])
      : cadeia(tabela),
  rpc: (fn: string) => {
    estado.rpcs.push(fn);
    return Promise.resolve({ data: 0, error: null });
  },
};

vi.mock("@/lib/auth/cron-auth", () => ({ autorizaCron: () => true }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => clienteFalso }));
vi.mock("@/lib/channels/reprocessar-arquivo-de-webhook", () => ({
  reprocessarArquivoDeWebhooks: async () => {
    estado.rodada += 1;
    return { lidas: 0, processadas: 0, ainda_falhando: 0, desistidas: 0 };
  },
}));
vi.mock("@/lib/followup/engine", () => ({
  createSupabaseAdminClient: () => ({}) as never,
  runFollowupTick: async () => {
    estado.rodada += 1;
    return { claimed: 0, advanced: 0, scheduled: 0, failed: 0, dead: 0 };
  },
}));
vi.mock("@/lib/followup/agent-followup-gate", () => ({ createSupabaseFollowupGateDb: () => ({}) as never }));
vi.mock("@/lib/followup/silence-sweep", () => ({
  createSupabaseSilenceSweepDb: () => ({}) as never,
  runSilenceSweep: async () => {
    estado.rodada += 1;
    return { enrolled: 0, pointers_gated_out: 0, skipped_existing: 0, skipped_cooldown: 0 };
  },
}));
vi.mock("@/lib/followup/enviar-texto-fixo", () => ({
  enviarTextoFixoPendente: async () => {
    estado.rodada += 1;
  },
}));
vi.mock("@/lib/followup/atendimento", () => ({ encerrarRoteirosVencidos: async () => 0 }));
vi.mock("@/lib/channels/aviso-do-agendador", () => ({ sincronizarAvisoDoAgendador: async () => undefined }));
vi.mock("@/lib/channels/central-de-pausa", () => ({ sincronizarAvisoDePausa: async () => undefined }));

import { GET as webhookReplay } from "@/app/api/v1/cron/webhook-replay/route";
import { GET as followupFlowWorker } from "@/app/api/v1/cron/followup-flow-worker/route";
import { GET as channelPauseScheduler } from "@/app/api/v1/cron/channel-pause-scheduler/route";
import { GET as propostaTravada } from "@/app/api/v1/cron/proposta-travada/route";

type Rota = (req: NextRequest) => Promise<Response>;

function chamar(rota: Rota, caminho: string): Promise<Response> {
  return rota(new NextRequest(`http://local/api/v1/cron/${caminho}`, { headers: { authorization: "Bearer teste" } }));
}

const dadosDe = async (res: Response) => ((await res.json()) as { data: Record<string, unknown> }).data;

/** Semeia o retrato: tudo com trabalho, menos o que o caso desligar. */
function retrato(desligados: Partial<Record<RecursoDoCron, false>>): void {
  semearRetrato({
    ...(Object.fromEntries(RECURSOS_DO_CRON.map((r) => [r, true])) as Record<RecursoDoCron, boolean>),
    ...desligados,
  });
}

afterEach(() => {
  esquecerRetrato();
});

beforeEach(() => {
  esquecerRetrato();
  estado.consultas = {};
  estado.rpcs = [];
  estado.rodada = 0;
});

describe("webhook-replay", () => {
  it("desligado: sai cedo, sem NENHUM from() ao PostgREST", async () => {
    retrato({ webhook_replay: false });
    const dados = await dadosDe(await chamar(webhookReplay, "webhook-replay"));

    expect(dados).toMatchObject({ pulado: "recurso_ocioso" });
    expect(estado.rodada).toBe(0);
    expect(estado.consultas).toEqual({});
  });

  it("ligado: o replay roda", async () => {
    retrato({});
    await chamar(webhookReplay, "webhook-replay");
    expect(estado.rodada).toBe(1);
  });
});

describe("followup-flow-worker", () => {
  it("os três recursos desligados: nenhuma das três rodadas e nenhum from()", async () => {
    retrato({ followup: false, followup_silencio: false, fila_followup: false });
    const dados = await dadosDe(await chamar(followupFlowWorker, "followup-flow-worker"));

    expect(dados).toMatchObject({
      claimed: 0,
      recursos: { followup: false, followup_silencio: false, fila_followup: false },
    });
    expect(estado.rodada).toBe(0);
    // Há compromisso elegível mesmo com as três filas de follow-up paradas.
    expect(estado.consultas).toEqual({});
    expect(estado.rpcs).toEqual(["fn_appointment_confirmation_sweep"]);
  });

  it("agenda vazia evita a RPC de confirmação sem interromper o follow-up", async () => {
    retrato({ confirmacao_de_presenca: false, followup_silencio: false, fila_followup: false });
    const dados = await dadosDe(await chamar(followupFlowWorker, "followup-flow-worker"));
    expect(estado.rpcs).not.toContain("fn_appointment_confirmation_sweep");
    expect(estado.rodada).toBe(1);
    expect(dados).toMatchObject({ confirmation_sweep: { ok: true, avisos: 0 }, recursos: { confirmacao_de_presenca: false } });
  });

  it("só o follow-up ligado: o tick roda e o silêncio/dreno não", async () => {
    retrato({ followup_silencio: false, fila_followup: false });
    const dados = await dadosDe(await chamar(followupFlowWorker, "followup-flow-worker"));

    expect(dados).toMatchObject({ recursos: { followup: true, followup_silencio: false, fila_followup: false } });
    expect(estado.rodada).toBe(1);
  });
});

describe("channel-pause-scheduler", () => {
  it("desligado: sai cedo, sem NENHUM from() ao PostgREST", async () => {
    retrato({ pausa_de_canal: false });
    const dados = await dadosDe(await chamar(channelPauseScheduler, "channel-pause-scheduler"));

    expect(dados).toMatchObject({ pulado: "recurso_ocioso" });
    expect(estado.consultas).toEqual({});
  });

  it("ligado: a batida lê as janelas de verdade", async () => {
    retrato({});
    await chamar(channelPauseScheduler, "channel-pause-scheduler");
    expect(estado.consultas.channel_schedules).toBeGreaterThan(0);
  });
});

describe("proposta-travada", () => {
  it("desligado: sai cedo, sem NENHUM from() ao PostgREST", async () => {
    retrato({ propostas: false });
    const dados = await dadosDe(await chamar(propostaTravada, "proposta-travada"));

    expect(dados).toMatchObject({ pulado: "recurso_ocioso" });
    expect(estado.consultas).toEqual({});
  });

  it("ligado: varre as propostas em `enviando`", async () => {
    retrato({});
    await chamar(propostaTravada, "proposta-travada");
    expect(estado.consultas.crm_proposals).toBeGreaterThan(0);
  });
});
