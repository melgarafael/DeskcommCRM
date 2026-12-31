/**
 * FIGURINHA REBAIXADA A IMAGEM CONTA COMO TEXTO NA TRAVA DE REPETIÇÃO (#6279).
 *
 * ─── O defeito medido ──────────────────────────────────────────────────────
 *
 * Num canal SEM a capacidade `figurinha` (`lib/channels/capabilities.ts`), o
 * `sendMessageHandler` rebaixa o passo pedido como figurinha a imagem
 * (`tipoDoEnvioNoCanal`) e o texto do passo vira legenda, que o cliente lê.
 * Só que o turno do follow-up (`sendFixedOutbound`, em
 * `lib/agent-engine/agent/followup-turn.ts`) decidia se o texto chega ao
 * cliente olhando a mídia PEDIDA (sticker), e não a que o canal entrega
 * (imagem). Resultado: a trava de repetição chaveava só pelo arquivo e deixava
 * passar o mesmo texto com figurinhas diferentes — mesmo sendo uma legenda que
 * o cliente lê.
 *
 * ─── A régua que este arquivo trava ────────────────────────────────────────
 *
 * 1. num canal SEM figurinha, figurinhas DIFERENTES com o mesmo texto caem na
 *    trava como texto repetido (`mass_identical`) — a chave é o texto;
 * 2. num canal QUE entrega figurinha (WAHA), o comportamento de hoje continua:
 *    arquivos diferentes com o mesmo texto PASSAM (a chave é o arquivo), e o
 *    MESMO arquivo reenviado segue VETADO.
 *
 * O turno é o de verdade (`createFollowupTurnHandler`) e o gate `spinning` é o
 * real; só `runBeforeSend` é dublê para anotar o que o turno lhe entregou.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { JobRow } from "@/lib/agent-engine/queue/queue";

import { BEFORE_SEND_GATES, type GateContext } from "@/lib/agent-engine/guardrails/before-send";
import { hashNormalized, normalizeCopy } from "@/lib/agent-engine/spinning/engine";
import { SPINNING_DEFAULTS } from "@/lib/agent-engine/spinning/defaults";
import { PACING_DEFAULTS } from "@/lib/agent-engine/pacing/defaults";

const TEXTO_DO_PASSO = "segue a figurinha do passo";
const FIGURINHA_1 = "https://cdn.exemplo.com/f/passo-1.webp";
const FIGURINHA_2 = "https://cdn.exemplo.com/f/passo-2.webp";
const FIGURINHA_3 = "https://cdn.exemplo.com/f/passo-3.webp";

const { chamadasDaCadeia } = vi.hoisted(() => ({
  chamadasDaCadeia: [] as Array<{ body: string; chaveDeRepeticao?: string }>,
}));
vi.mock("@/lib/agent-engine/guardrails/before-send", async (original) => ({
  ...(await original<typeof import("@/lib/agent-engine/guardrails/before-send")>()),
  runBeforeSend: vi.fn(async (args: { body: string; chaveDeRepeticao?: string }) => {
    chamadasDaCadeia.push({
      body: args.body,
      ...(args.chaveDeRepeticao !== undefined ? { chaveDeRepeticao: args.chaveDeRepeticao } : {}),
    });
    return { status: "sent", outcome: { kind: "sent" }, trace: [] };
  }),
}));
vi.mock("@/lib/agent-engine/agent/human-handoff", () => ({ isLeadInHandoff: vi.fn(async () => false) }));
vi.mock("@/lib/agent-engine/edge/crm/get-lead-context", () => ({
  getLeadContext: vi.fn(async () => ({
    ok: true,
    context: { contact: { is_blocked: false } },
    lgpd: { isAnonymized: false, isProspecting: false, legalBasis: {} },
  })),
}));
vi.mock("@/lib/agent-engine/cron/scheduler", () => ({ scheduleCronJob: vi.fn(async () => undefined) }));

const gateSpinning = BEFORE_SEND_GATES.find((gate) => gate.name === "spinning");
if (gateSpinning === undefined) throw new Error("o gate `spinning` sumiu da cadeia");

function janela(...chaves: string[]) {
  return chaves.map((chave) => {
    const normalizedText = normalizeCopy(chave);
    return { normalizedText, normalizedHash: hashNormalized(normalizedText) };
  });
}

function baseCtx(overrides: Partial<GateContext> = {}): GateContext {
  return {
    now: new Date("2026-11-30T12:00:00Z"),
    body: TEXTO_DO_PASSO,
    optedOut: false,
    provider: "meta_cloud",
    pacing: {
      knobs: PACING_DEFAULTS,
      state: { lastSentAt: null, sentToday: 0, numberActivatedAt: null },
      crmDailyLimit: null,
    },
    spinning: { knobs: SPINNING_DEFAULTS, window: [] },
    promise: { table: null },
    semanticPromise: null,
    disclosure: { template: null, isFirstOutbound: false, mode: "inject" },
    lgpd: null,
    casesEnabled: false,
    hasOpenCase: false,
    openedCaseThisTurn: false,
    ...overrides,
  };
}

const ORG = "org-1";
const LEAD = "lead-1";
const CONVERSA = "conversa-1";
const boundary = {
  organization_id: ORG,
  contact_id: LEAD,
  conversation_id: CONVERSA,
  service_revision: 1,
  demanda_id: null,
  demanda_revision: null,
};

function job(payload: Record<string, unknown>): JobRow {
  const agora = new Date("2026-11-30T12:00:00Z");
  return {
    id: "job-1",
    organization_id: ORG,
    contact_id: LEAD,
    kind: "followup_turn",
    source_event_id: null,
    payload: {
      followup_enrollment_id: "11111111-1111-4111-8111-111111111111",
      node_id: "a1",
      purpose: "send_message",
      fixed_body: TEXTO_DO_PASSO,
      ...payload,
      service_boundary: boundary,
    },
    status: "running",
    priority: 0,
    run_after: agora,
    attempts: 1,
    max_attempts: 3,
    last_error: null,
    locked_by: "w1",
    locked_at: agora,
    created_at: agora,
  } as JobRow;
}

/** Pool mínimo do turno: o provedor é o do canal desta conversa. */
function fakePool(provider: string) {
  const query = vi.fn(async (sql: string): Promise<{ rows: Array<Record<string, unknown>>; rowCount?: number }> => {
    if (sql.includes("d.fechada_em::text")) return { rows: [{ ...boundary, status: "open", demanda_fechada_em: null }] };
    if (/from channel_sessions s/.test(sql)) {
      return { rows: [{ provider, last_inbound_at: new Date("2026-11-30T11:00:00Z") }] };
    }
    if (/from conversations/.test(sql)) return { rows: [{ id: CONVERSA, channel_session_id: "canal-1", archived_at: null }] };
    if (sql.includes("select current_node_id, status from followup_enrollments")) {
      return { rows: [{ current_node_id: "a1", status: "active" }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
  return { query } as never;
}

function deps() {
  return {
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    clock: () => new Date("2026-11-30T12:00:00Z"),
    crmCfg: {},
    llmCfg: {},
    knobs: {},
    channel: () => ({ send: vi.fn(async () => ({ ok: true })) }),
    completeFollowupTurn: vi.fn(async () => undefined),
  } as never;
}

let criarHandler: typeof import("@/lib/agent-engine/agent/followup-turn").createFollowupTurnHandler;
beforeAll(async () => {
  ({ createFollowupTurnHandler: criarHandler } = await import("@/lib/agent-engine/agent/followup-turn"));
}, 60_000);
beforeEach(() => {
  chamadasDaCadeia.length = 0;
});

async function oQueOTurnoEntrega(provider: string, payload: Record<string, unknown>) {
  const antes = chamadasDaCadeia.length;
  await criarHandler(deps())(job(payload), fakePool(provider), { workerId: "w1" });
  expect(chamadasDaCadeia.length).toBe(antes + 1);
  return chamadasDaCadeia[chamadasDaCadeia.length - 1]!;
}

const gravado = (envio: { body: string; chaveDeRepeticao?: string }) =>
  envio.chaveDeRepeticao ?? envio.body;

function julgar(envio: { body: string; chaveDeRepeticao?: string }, ...anteriores: string[]) {
  return gateSpinning!.evaluate(
    baseCtx({
      body: envio.body,
      ...(envio.chaveDeRepeticao !== undefined ? { chaveDeRepeticao: envio.chaveDeRepeticao } : {}),
      spinning: { knobs: SPINNING_DEFAULTS, window: janela(...anteriores) },
    }),
  );
}

describe("figurinha rebaixada a imagem conta como texto (#6279)", () => {
  it("⭐ canal SEM figurinha: figurinhas DIFERENTES com o mesmo texto caem na trava como texto repetido", async () => {
    const envios = [];
    for (const url of [FIGURINHA_1, FIGURINHA_2, FIGURINHA_3]) {
      envios.push(await oQueOTurnoEntrega("meta_cloud", { fixed_media_url: url, fixed_enviar_como: "figurinha" }));
    }
    // O canal rebaixa a figurinha a imagem COM legenda: a chave é o texto, não o arquivo.
    for (const envio of envios) {
      expect(envio.body).toBe(TEXTO_DO_PASSO);
      expect(envio.chaveDeRepeticao).toBeUndefined();
    }
    expect(julgar(envios[2]!, gravado(envios[0]!), gravado(envios[1]!))).toMatchObject({
      pass: false,
      code: "mass_identical",
    });
  });

  it("canal COM figurinha: arquivos DIFERENTES com o mesmo texto continuam PASSANDO", async () => {
    const envios = [];
    for (const url of [FIGURINHA_1, FIGURINHA_2, FIGURINHA_3]) {
      envios.push(await oQueOTurnoEntrega("waha", { fixed_media_url: url, fixed_enviar_como: "figurinha" }));
    }
    for (const envio of envios) expect(envio.chaveDeRepeticao).toBeDefined();
    expect(julgar(envios[2]!, gravado(envios[0]!), gravado(envios[1]!))).toEqual({ pass: true });
  });

  it("canal COM figurinha: o MESMO arquivo repetido continua VETADO", async () => {
    const payload = { fixed_media_url: FIGURINHA_1, fixed_enviar_como: "figurinha" };
    const um = await oQueOTurnoEntrega("waha", payload);
    const dois = await oQueOTurnoEntrega("waha", payload);
    const tres = await oQueOTurnoEntrega("waha", payload);
    expect(julgar(tres, gravado(um), gravado(dois))).toMatchObject({ pass: false, code: "mass_identical" });
  });
});
