/**
 * A FRASE DO AVISO CONFIGURADA PELO TENANT VENCE A FALA RETIDA DO MODELO.
 *
 * ## O defeito, medido no webchat de teste (Macro, 12/12/2026)
 *
 * Com `cases_enabled = false`, a descrição de `request_human_handoff` manda o modelo
 * "avisar que vai chamar alguém da equipe" ANTES de chamar a tool. O `casePromiseGate`
 * veta essa fala (passagem prometida sem a tool) e a RETÉM (#5525); quando a tool vem,
 * `decidirAvisoAntesDaPassagem` devolvia o corpo retido, e ele saía no lugar da frase
 * que o tenant configurou em `ai_agents.config.aviso_de_handoff`. Resultado: 4 de 4
 * passagens de visita e de ligação com "Vou chamar alguém da equipe para…", enquanto o
 * tenant tinha escolhido "Só um instante que já te retorno por aqui.".
 *
 * ## A regra
 *
 * Com frase configurada, o corpo retido é consumido e DESCARTADO, e a frase do tenant
 * ocupa o lugar dele: mesma via, mesmas travas, inclusive o teto de respostas (#5530 —
 * a prova com o teto está em `5530-fala-retida-respeita-o-teto.test.ts`). Sem frase
 * configurada, nada muda (o comportamento do #5525).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type pg from "pg";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";

import {
  CODIGO_DA_PROMESSA_RETIDA,
  criarAvisoDePassagemPendente,
  decidirAvisoAntesDaPassagem,
  reterPromessaDePassagem,
} from "@/lib/agent-engine/agent/aviso-de-passagem-pendente";
import {
  casePromiseGate,
  runBeforeSend,
  type RunBeforeSendArgs,
} from "@/lib/agent-engine/guardrails/before-send";

const INBOUND = "lib/agent-engine/agent/inbound-turn.ts";

/** A fala que vazou no teste — a que a descrição da tool induz. */
const FALA_DO_MODELO = "Vou chamar alguém da equipe para confirmar a agenda da sua visita.";
/** A frase que o tenant configurou. */
const FRASE_DO_TENANT = "Só um instante que já te retorno por aqui.";

function poolFalso(): pg.Pool {
  const client = { query: vi.fn(async () => ({ rows: [] as unknown[] })), release: vi.fn() };
  const pool = { connect: vi.fn(async () => client), query: vi.fn(async () => ({ rows: [] as unknown[] })) };
  return pool as unknown as pg.Pool;
}

function argsDoTurno(body: string): RunBeforeSendArgs {
  return {
    pool: poolFalso(),
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never,
    tenantId: "00000000-0000-4000-8000-000000000001",
    leadId: "00000000-0000-4000-8000-000000000002",
    jobId: "00000000-0000-4000-8000-000000000003",
    channelSessionId: "00000000-0000-4000-8000-000000000004",
    body,
    optedOutThisTurn: false,
    crmDailyLimit: null,
    now: new Date("2026-12-12T12:00:00.000Z"),
    rng: () => 0,
    sleep: async () => {},
    gates: [casePromiseGate],
    send: async () => ({ kind: "sent", idempotencyKey: "k", messageId: "m" }),
    casesEnabled: false,
    handoffFeitoNesteTurno: false,
    enforceInternalVocabulary: true,
  } as RunBeforeSendArgs;
}

/** Retém a fala do modelo pelo caminho real: veto do gate → `reterPromessaDePassagem`. */
async function reterFalaDoModelo() {
  const pendente = criarAvisoDePassagemPendente();
  const veto = await runBeforeSend(argsDoTurno(FALA_DO_MODELO));
  expect(veto.status === "vetoed" ? veto.code : veto.status).toBe(CODIGO_DA_PROMESSA_RETIDA);
  expect(reterPromessaDePassagem(pendente, CODIGO_DA_PROMESSA_RETIDA, FALA_DO_MODELO)).toBe(true);
  return pendente;
}

describe("frase configurada × fala retida", () => {
  it("corpo retido + frase configurada = só o aviso do tenant (a fala do modelo não sai)", async () => {
    const pendente = await reterFalaDoModelo();
    // piso de reserva: o modelo não tinha falado, então se a frase for barrada o piso sai
    expect(decidirAvisoAntesDaPassagem(pendente, false, FRASE_DO_TENANT)).toEqual({
      corpoRetido: FRASE_DO_TENANT,
      piso: true,
      daFraseConfigurada: true,
    });
    // consumido: nada fica guardado para uma segunda passagem
    expect(pendente.corpo).toBeNull();
    expect(decidirAvisoAntesDaPassagem(pendente, true, FRASE_DO_TENANT)).toEqual({ corpoRetido: null, piso: false });
  });

  it("mesmo com o modelo já tendo falado no turno, a promessa retida vira a frase do tenant", async () => {
    const pendente = await reterFalaDoModelo();
    expect(decidirAvisoAntesDaPassagem(pendente, true, FRASE_DO_TENANT)).toEqual({
      corpoRetido: FRASE_DO_TENANT,
      piso: false,
      daFraseConfigurada: true,
    });
  });

  it("SEM frase configurada, nada muda: a fala retida sai, como no #5525", async () => {
    const pendente = await reterFalaDoModelo();
    expect(decidirAvisoAntesDaPassagem(pendente, true, null)).toEqual({
      corpoRetido: FALA_DO_MODELO,
      piso: false,
    });
    const omitido = await reterFalaDoModelo();
    expect(decidirAvisoAntesDaPassagem(omitido, false)).toEqual({ corpoRetido: FALA_DO_MODELO, piso: true });
  });

  it("sem fala retida, a frase configurada não muda o piso (pede humano: piso só quando o modelo calou)", () => {
    expect(decidirAvisoAntesDaPassagem(criarAvisoDePassagemPendente(), false, FRASE_DO_TENANT)).toEqual({
      corpoRetido: null,
      piso: true,
    });
    expect(decidirAvisoAntesDaPassagem(criarAvisoDePassagemPendente(), true, FRASE_DO_TENANT)).toEqual({
      corpoRetido: null,
      piso: false,
    });
  });
});

describe("a fiação no turno", () => {
  it("a frase do tenant leva só o teto: as travas de conteúdo do modelo ficam de fora", () => {
    const texto = readFileSync(join(process.cwd(), INBOUND), "utf8");
    expect(texto).toContain(
      "...(decisao.daFraseConfigurada === true ? {} : await travasDoCorpoDoModelo()),",
    );
  });

  it("o turno informa a frase configurada do agente à decisão (consumo único)", () => {
    const texto = readFileSync(join(process.cwd(), INBOUND), "utf8");
    const arvore = ts.createSourceFile(INBOUND, texto, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const chamadas: ts.CallExpression[] = [];
    const visitar = (no: ts.Node): void => {
      if (ts.isCallExpression(no) && no.expression.getText(arvore) === "decidirAvisoAntesDaPassagem") chamadas.push(no);
      ts.forEachChild(no, visitar);
    };
    visitar(arvore);
    expect(chamadas).toHaveLength(1);
    const terceiro = chamadas[0]!.arguments[2];
    expect(terceiro, "a decisão não recebe a frase configurada").toBeDefined();
    // O texto exato: a frase do agente (ou null), não um booleano derivado dela.
    expect(terceiro!.getText(arvore)).toBe("agentConfig?.fraseDoAviso ?? null");
  });
});
