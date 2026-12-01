import { describe, expect, it } from "vitest";

import {
  casePromiseGate,
  RAZAO_DE_PASSAGEM_SEM_CASO,
  type GateContext,
} from "@/lib/agent-engine/guardrails/before-send";
import { PACING_DEFAULTS } from "@/lib/agent-engine/pacing/defaults";
import { SPINNING_DEFAULTS } from "@/lib/agent-engine/spinning/defaults";

/**
 * #5525 — COM CASOS DESLIGADOS, O AVISO DE PASSAGEM NÃO PODE SAIR SOZINHO.
 *
 * O defeito, medido na issue (8% das respostas de pedidos que exigem passagem):
 * com `cases_enabled = false` o agente escrevia "vou passar para o atendimento
 * humano" e terminava o turno SEM chamar `request_human_handoff`. O
 * `casePromiseGate` saía em `if (!ctx.casesEnabled) return { pass: true }` antes
 * do par promessa→ação da passagem — o cliente lia o aviso e ninguém acionava
 * atendimento.
 *
 * O conserto: o turno leva ao gate o FATO da passagem (`handoffFeitoNesteTurno`,
 * de `passouParaAEquipe`); com os casos desligados, a promessa explícita de
 * passagem (`detectHumanHandoffPromise`) só passa quando a passagem foi acionada
 * naquele turno. A família do RETORNO ("nossa equipe vai te responder") continua
 * no caminho do `followup`, e o texto comum continua passando.
 *
 * NOTA DE COBERTURA (declarada no PR): a frase LITERAL da issue ("para
 * atendimento humano") não está no vocabulário de alvos do detector atual
 * (`atendente`, `equipe`, `time`, `setor`, `responsável`…). Estes casos usam a
 * família que o detector JÁ pega; estender o léxico é assunto de
 * `human-promise.ts`, fora do escopo deste conserto.
 */

function baseCtx(overrides: Partial<GateContext> = {}): GateContext {
  return {
    now: new Date("2026-12-01T12:00:00Z"),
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

/** A promessa explícita de PASSAGEM que o detector léxico acha. */
const PROMESSA_DE_PASSAGEM =
  "Perfeito! Vou passar você para um atendente da nossa equipe agora.";

/** A promessa de RETOMADA — NÃO é passagem (#3725/#3816). */
const PROMESSA_DE_RETORNO = "Nossa equipe vai te responder em breve.";

describe("#5525 — casos desligados, promessa de passagem sem a chamada", () => {
  it("(a) promessa explícita + handoffFeitoNesteTurno ausente → VETA com a razão da passagem", () => {
    const v = casePromiseGate.evaluate(baseCtx({ body: PROMESSA_DE_PASSAGEM }));
    expect(v).toMatchObject({
      pass: false,
      code: "handoff_promise_without_handoff",
      reason: RAZAO_DE_PASSAGEM_SEM_CASO,
    });
  });

  it("(b) a MESMA frase com a passagem acionada neste turno → PASSA", () => {
    const v = casePromiseGate.evaluate(
      baseCtx({ body: PROMESSA_DE_PASSAGEM, handoffFeitoNesteTurno: true }),
    );
    expect(v).toEqual({ pass: true });
  });

  it("(c) promessa de RETORNO não vira passagem: segue o caminho do followup", () => {
    const v = casePromiseGate.evaluate(
      baseCtx({
        body: PROMESSA_DE_RETORNO,
        followup: { disponivel: true, agendadoNesteTurno: false },
      }),
    );
    expect(v).toMatchObject({ pass: false, code: "followup_promise_without_followup" });
    expect((v as { code?: string }).code).not.toBe("handoff_promise_without_handoff");
  });

  it("(d) texto comum sem promessa → PASSA", () => {
    const v = casePromiseGate.evaluate(baseCtx({ body: "Claro, segue o orçamento" }));
    expect(v).toEqual({ pass: true });
  });

  it("(e) casos LIGADOS inalterados: a promessa de passagem continua pedindo CASO", () => {
    const semPassagem = casePromiseGate.evaluate(
      baseCtx({ body: PROMESSA_DE_PASSAGEM, casesEnabled: true, handoffDisponivel: true }),
    );
    expect(semPassagem).toMatchObject({
      pass: false,
      code: "case_promise_without_case",
      reason: RAZAO_DE_PASSAGEM_SEM_CASO,
    });
    // O ramo novo só existe com casos desligados: nem com a passagem acionada
    // ele libera o caminho de casos ligados (que exige caso aberto).
    const comPassagem = casePromiseGate.evaluate(
      baseCtx({
        body: PROMESSA_DE_PASSAGEM,
        casesEnabled: true,
        handoffDisponivel: true,
        handoffFeitoNesteTurno: true,
      }),
    );
    expect(comPassagem).toMatchObject({ pass: false, code: "case_promise_without_case" });
  });
});
