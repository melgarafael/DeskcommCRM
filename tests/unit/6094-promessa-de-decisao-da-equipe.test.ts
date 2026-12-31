import { describe, expect, it } from "vitest";

import {
  criarParadaAposEnvioFinal,
  envioAnunciaAcaoSeguinte,
} from "@/lib/agent-engine/agent/parada-apos-envio";
import {
  casePromiseGate,
  RAZAO_DE_PASSAGEM_SEM_CASO,
  type GateContext,
} from "@/lib/agent-engine/guardrails/before-send";
import {
  detectHumanHandoffPromise,
  detectHumanPromise,
} from "@/lib/agent-engine/guardrails/human-promise";
import { PACING_DEFAULTS } from "@/lib/agent-engine/pacing/defaults";
import { SPINNING_DEFAULTS } from "@/lib/agent-engine/spinning/defaults";

/**
 * #6094 — "ESSA DECISÃO É DA EQUIPE" NÃO ENCERRA O TURNO SEM A PASSAGEM.
 *
 * ─── O defeito medido ────────────────────────────────────────────────────────
 *
 * Num pedido para cobrir preço de concorrente, o agente respondeu "Não consigo
 * confirmar por aqui se a gente cobre o preço de outra clínica: essa decisão é
 * da equipe" com `encerra_turno: true` e o laço parou ("laço encerrado após
 * envio final declarado") antes de `request_human_handoff`. A conversa ficou em
 * `ai_handling`, sem passagem — e o `case_promise` deu `pass` no envio.
 *
 * ─── A causa, e a saída escolhida ────────────────────────────────────────────
 *
 * A trava do laço (`parada-apos-envio.ts`, condição 4) e o freio dos casos
 * desligados (`case_promise`) dependem do MESMO detector léxico. Ele não
 * conhecia a frase: "é da equipe" não tem verbo de encaminhar nem "equipe vai…".
 * A saída escolhida é (b): ampliar o que conta como promessa de PASSAGEM no
 * `human-promise.ts` (família de AÇÃO), para que o envio seja VETADO com
 * `handoff_promise_without_handoff` até a passagem de fato — e, no laço, para
 * que a marca `encerra_turno` não feche o turno. A opção (a) — "o laço recusa
 * encerrar" — já existia e não alcançava esta frase; sem o léxico, nenhuma das
 * duas metades vê a promessa.
 *
 * ─── O histórico ─────────────────────────────────────────────────────────────
 *
 * O modelo repetiu o padrão numa conversa COM passagens anteriores. O que conta
 * é SEMPRE o turno corrente: `steps` é o turno que está rodando, e
 * `passouParaAEquipe` nasce `false` a cada turno. A passagem de ontem não é
 * promessa cumprida hoje — os dois últimos casos fixam isso.
 */

const FRASE_DA_ISSUE =
  "Não consigo confirmar por aqui se a gente cobre o preço de outra clínica: essa decisão é da equipe.";
const ALEGACAO_DE_POSSE = "O seu pedido já está com a equipe.";
const NEUTRO = "Funcionamos de segunda a sexta, das 9h às 18h.";

interface Chamada {
  toolName: string;
  input: Record<string, unknown>;
  output?: unknown;
}

function passo(chamadas: Chamada[]) {
  return {
    toolCalls: chamadas.map((c, i) => ({ toolCallId: `c${i}`, toolName: c.toolName, input: c.input })),
    toolResults: chamadas
      .filter((c) => "output" in c)
      .map((c, i) => ({ toolCallId: `c${i}`, toolName: c.toolName, input: c.input, output: c.output })),
  };
}

const ENVIADA = { ok: true, status: "enviada", message_id: "m1" };
const HANDOFF_OK = {
  toolName: "request_human_handoff",
  input: {},
  output: { ok: true, status: "handed_off" },
};

const envio = (body: string, extra: Record<string, unknown> = {}): Chamada => ({
  toolName: "send_message",
  input: { body, ...extra },
  output: ENVIADA,
});
const final = (body: string) => envio(body, { encerra_turno: true });

function para(passos: ReturnType<typeof passo>[], casoAberto = false): boolean {
  const parada = criarParadaAposEnvioFinal({
    handoffKeywords: [],
    casoAbertoNesteTurno: () => casoAberto,
    retornoAgendadoNesteTurno: () => false,
  });
  return parada({ steps: passos as never }) as boolean;
}

function baseCtx(overrides: Partial<GateContext> = {}): GateContext {
  return {
    now: new Date("2026-12-12T12:00:00Z"),
    body: "",
    optedOut: false,
    provider: "waha",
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

describe("#6094 — a frase da issue é promessa de PASSAGEM (léxico)", () => {
  it("detectHumanPromise e detectHumanHandoffPromise a reconhecem", () => {
    expect(detectHumanPromise(FRASE_DA_ISSUE)).toBe(true);
    expect(detectHumanHandoffPromise(FRASE_DA_ISSUE)).toBe(true);
  });

  it("a alegação de posse ('já está com a equipe') continua sendo passagem explícita", () => {
    expect(detectHumanPromise(ALEGACAO_DE_POSSE)).toBe(true);
    expect(detectHumanHandoffPromise(ALEGACAO_DE_POSSE)).toBe(true);
  });
});

describe("#6094 — promessa sem passagem NÃO encerra o laço", () => {
  it("a frase da issue com encerra_turno: true segura o turno", () => {
    expect(para([passo([final(FRASE_DA_ISSUE)])])).toBe(false);
    expect(envioAnunciaAcaoSeguinte(FRASE_DA_ISSUE, [], { humanoAcionado: false, retornoGarantido: false })).toBe(true);
  });

  it("a promessa feita num passo anterior segura o envio neutro marcado depois", () => {
    expect(para([passo([envio(FRASE_DA_ISSUE)]), passo([final(NEUTRO)])])).toBe(false);
  });

  it("com a passagem FEITA neste turno, o mesmo envio pode encerrar", () => {
    expect(para([passo([HANDOFF_OK]), passo([final(FRASE_DA_ISSUE)])])).toBe(true);
    expect(para([passo([final(FRASE_DA_ISSUE)])], true)).toBe(true);
  });
});

describe("#6094 — o case_promise veta o envio até a passagem (casos desligados)", () => {
  it("promessa de decisão da equipe sem handoff neste turno → veta com a razão da passagem", () => {
    const v = casePromiseGate.evaluate(
      baseCtx({ body: FRASE_DA_ISSUE, handoffFeitoNesteTurno: false }),
    );
    expect(v).toMatchObject({
      pass: false,
      code: "handoff_promise_without_handoff",
      reason: RAZAO_DE_PASSAGEM_SEM_CASO,
    });
  });

  it("a mesma frase com a passagem feita neste turno → passa", () => {
    expect(
      casePromiseGate.evaluate(baseCtx({ body: FRASE_DA_ISSUE, handoffFeitoNesteTurno: true })),
    ).toEqual({ pass: true });
  });

  it("sem o campo (envio que não é o turno de inbound) → passa: o freio é opt-in", () => {
    expect(casePromiseGate.evaluate(baseCtx({ body: FRASE_DA_ISSUE }))).toEqual({ pass: true });
  });

  it("texto neutro continua passando", () => {
    expect(
      casePromiseGate.evaluate(baseCtx({ body: NEUTRO, handoffFeitoNesteTurno: false })),
    ).toEqual({ pass: true });
  });
});

describe("#6094 — conversa com passagens ANTERIORES no histórico", () => {
  /**
   * Dois turnos da MESMA conversa. O predicado e o gate só recebem o turno
   * corrente: a passagem do turno 1 não pode liberar o turno 2.
   */
  const turno1 = [passo([HANDOFF_OK]), passo([final(NEUTRO)])];
  const turno2 = [passo([final(ALEGACAO_DE_POSSE)])];

  it("o turno 1 encerra com a passagem feita", () => {
    expect(para(turno1)).toBe(true);
  });

  it("o turno 2 COM o turno 1 no histórico ainda segura o laço sem nova passagem", () => {
    // O histórico (turno1) NÃO entra em `steps`: a trava olha só o turno que roda.
    expect(para(turno2)).toBe(false);
    // E só para de verdade quando a passagem acontece NESTE turno.
    expect(para([passo([HANDOFF_OK]), ...turno2])).toBe(true);
  });

  it("a passagem de ontem não conta como passagem de hoje no case_promise", () => {
    // `handoffFeitoNesteTurno` é o fato do turno corrente (nasce false; só vira
    // true na chamada bem-sucedida do próprio turno). O histórico não o move.
    const v = casePromiseGate.evaluate(
      baseCtx({ body: ALEGACAO_DE_POSSE, handoffFeitoNesteTurno: false }),
    );
    expect(v).toMatchObject({ pass: false, code: "handoff_promise_without_handoff" });
  });
});
