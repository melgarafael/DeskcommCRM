/**
 * #5525 — CR do mantenedor, item 3: o caminho novo de retenção não tinha teste.
 *
 * O que falta cobrir, nas palavras dele: "promessa vetada, depois a tool, depois
 * o corpo retido entregue antes da passagem. E também o caso em que a tool não
 * vem e nada sai."
 *
 * ## Por que a prova é dividida assim
 *
 * O `execute` de `request_human_handoff` mora dentro de `runAgentTurn` — a função
 * monolítica que o repo já documentou como sem seam de teste (`case-guardrail`,
 * `handoff-por-orcamento`). A retenção em si saiu para
 * `lib/agent-engine/agent/aviso-de-passagem-pendente.ts`, então:
 *
 *   1. o ESTADO e a DECISÃO são provados de verdade, contra o gate de verdade
 *      (`runBeforeSend` com o veto real da frase da issue);
 *   2. a FIAÇÃO no turno é medida ONDE ELA MORA — na árvore de
 *      `inbound-turn.ts` —, com controle negativo: consumo único, dentro do
 *      `execute` da tool, ANTES de `applyRequestHumanHandoff` (que é quem arma o
 *      `force_human` via `stopGate`).
 *
 * ## E a outra metade do caminho novo
 *
 * `parada-apos-envio.ts` ganhou um ramo: a promessa VETADA segura o laço para o
 * modelo ainda poder chamar a tool. Ele não tinha teste nenhum — o que se mede
 * aqui é o par que discrimina: com o veto, o laço NÃO para (mesmo com envio
 * aceito e neutro depois); sem o veto, o mesmo turno para.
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
import { criarParadaAposEnvioFinal } from "@/lib/agent-engine/agent/parada-apos-envio";
import {
  casePromiseGate,
  runBeforeSend,
  type RunBeforeSendArgs,
} from "@/lib/agent-engine/guardrails/before-send";

const RAIZ = process.cwd();
const INBOUND = "lib/agent-engine/agent/inbound-turn.ts";

/** A frase literal da #5525 — a mesma do outro arquivo, e a que o gate veta. */
const FRASE_DA_ISSUE = "Vou passar seu pedido para atendimento humano, que vai avaliar a sua situacao.";

function poolFalso(): pg.Pool {
  const client = { query: vi.fn(async () => ({ rows: [] as unknown[] })), release: vi.fn() };
  const pool = { connect: vi.fn(async () => client), query: vi.fn(async () => ({ rows: [] as unknown[] })) };
  return pool as unknown as pg.Pool;
}

function argsDoTurno(extras: Partial<RunBeforeSendArgs> = {}): RunBeforeSendArgs {
  return {
    pool: poolFalso(),
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never,
    tenantId: "00000000-0000-4000-8000-000000000001",
    leadId: "00000000-0000-4000-8000-000000000002",
    jobId: "00000000-0000-4000-8000-000000000003",
    channelSessionId: "00000000-0000-4000-8000-000000000004",
    body: FRASE_DA_ISSUE,
    optedOutThisTurn: false,
    crmDailyLimit: null,
    now: new Date("2026-12-09T12:00:00.000Z"),
    rng: () => 0,
    sleep: async () => {},
    gates: [casePromiseGate],
    send: async () => ({ kind: "sent", idempotencyKey: "k", messageId: "m" }),
    // O turno de inbound informa os dois campos: casos desligados e a passagem
    // ainda não feita (o modelo está tentando falar ANTES da tool).
    casesEnabled: false,
    handoffFeitoNesteTurno: false,
    enforceInternalVocabulary: true,
    ...extras,
  } as RunBeforeSendArgs;
}

describe("#5525 item 3 — retenção da promessa de passagem", () => {
  it("(a) promessa vetada → corpo retido → a tool vem → o corpo retido sai ANTES da passagem", async () => {
    const pendente = criarAvisoDePassagemPendente();
    const veto = await runBeforeSend(argsDoTurno());
    expect(veto.status).toBe("vetoed");
    expect(veto.status === "vetoed" ? veto.code : null).toBe(CODIGO_DA_PROMESSA_RETIDA);

    // 1. o turno retém a fala barrada (é o que `inbound-turn.ts:6343` faz)
    expect(reterPromessaDePassagem(pendente, veto.status === "vetoed" ? veto.code : undefined, FRASE_DA_ISSUE)).toBe(true);
    expect(pendente.corpo).toBe(FRASE_DA_ISSUE);

    // 2. a tool vem: a decisão devolve exatamente o corpo guardado, para a cadeia
    //    do aviso (`avisarLeadDaEscalacao({ corpo })`) levar antes do `force_human`
    const decisao = decidirAvisoAntesDaPassagem(pendente, true);
    expect(decisao.corpoRetido).toBe(FRASE_DA_ISSUE);
    // e o piso genérico NÃO compete com ele
    expect(decisao.piso).toBe(false);
    // 3. consumido uma vez: a segunda passagem do turno não repete a fala
    expect(decidirAvisoAntesDaPassagem(pendente, true)).toEqual({ corpoRetido: null, piso: false });
  });

  it("(b) sem a tool, nada sai — e a retenção não tem despejo próprio", async () => {
    const pendente = criarAvisoDePassagemPendente();
    expect(reterPromessaDePassagem(pendente, CODIGO_DA_PROMESSA_RETIDA, FRASE_DA_ISSUE)).toBe(true);

    // Nada consome: o corpo segue guardado e o turno acaba com ele — não existe
    // `flush`, timer nem callback de envio neste módulo (a superfície é fechada).
    const superficie = Object.keys(
      await import("@/lib/agent-engine/agent/aviso-de-passagem-pendente"),
    ).sort();
    expect(superficie).toEqual(
      [
        "CODIGO_DA_PROMESSA_RETIDA",
        "criarAvisoDePassagemPendente",
        "decidirAvisoAntesDaPassagem",
        "reterPromessaDePassagem",
      ].sort(),
    );
    expect(pendente.corpo).toBe(FRASE_DA_ISSUE);
  });

  it("veto de OUTRA família não retém nem apaga o que já estava retido", async () => {
    const pendente = criarAvisoDePassagemPendente();
    expect(reterPromessaDePassagem(pendente, "followup_promise_without_followup", "x")).toBe(false);
    expect(pendente.corpo).toBeNull();

    reterPromessaDePassagem(pendente, CODIGO_DA_PROMESSA_RETIDA, FRASE_DA_ISSUE);
    expect(reterPromessaDePassagem(pendente, "spinning", "repetido")).toBe(false);
    expect(pendente.corpo).toBe(FRASE_DA_ISSUE);
  });

  it("corpo vazio não vira retenção (o piso continua sendo o certo)", () => {
    const pendente = criarAvisoDePassagemPendente();
    expect(reterPromessaDePassagem(pendente, CODIGO_DA_PROMESSA_RETIDA, "   ")).toBe(false);
    expect(decidirAvisoAntesDaPassagem(pendente, false)).toEqual({ corpoRetido: null, piso: true });
  });

  it("sem promessa retida, o comportamento de antes do #5525 continua: piso só quando o modelo calou", () => {
    expect(decidirAvisoAntesDaPassagem(criarAvisoDePassagemPendente(), false)).toEqual({
      corpoRetido: null,
      piso: true,
    });
    expect(decidirAvisoAntesDaPassagem(criarAvisoDePassagemPendente(), true)).toEqual({
      corpoRetido: null,
      piso: false,
    });
  });
});

/**
 * A FIAÇÃO — medida na árvore, porque o `execute` não é alcançável por unidade.
 */
function fonte(relativo: string): ts.SourceFile {
  const caminho = join(RAIZ, relativo);
  return ts.createSourceFile(caminho, readFileSync(caminho, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
}

function posicoes(arvore: ts.SourceFile, texto: string): number[] {
  const achadas: number[] = [];
  const visitar = (no: ts.Node): void => {
    if (ts.isCallExpression(no) && no.expression.getText(arvore) === texto) achadas.push(no.getStart(arvore));
    ts.forEachChild(no, visitar);
  };
  visitar(arvore);
  return achadas;
}

describe("#5525 item 3 — a fiação no turno", () => {
  it("consome a promessa retida uma única vez, dentro do execute da tool, ANTES de applyRequestHumanHandoff", () => {
    const arvore = fonte(INBOUND);
    const texto = readFileSync(join(RAIZ, INBOUND), "utf8");

    const consumos = posicoes(arvore, "decidirAvisoAntesDaPassagem");
    // Consumo ÚNICO: um segundo ponto de leitura seria um segundo caminho de
    // envio para o mesmo texto — exatamente o que faria a promessa sair sozinha.
    expect(consumos).toHaveLength(1);

    const inicioDaTool = texto.indexOf("AGENT_TOOL_DEFS.request_human_handoff");
    const handoff = texto.indexOf("applyRequestHumanHandoff(");
    expect(inicioDaTool).toBeGreaterThan(0);
    expect(handoff).toBeGreaterThan(0);
    // Controle negativo da medida: os dois marcadores existem e estão em ordem.
    expect(handoff).toBeGreaterThan(inicioDaTool);

    const consumo = consumos[0]!;
    expect(consumo).toBeGreaterThan(inicioDaTool);
    // ANTES da passagem: `applyRequestHumanHandoff` é quem grava `force_human`,
    // e o `stopGate` cala todo envio depois disso.
    expect(consumo).toBeLessThan(handoff);
  });

  it("retém pelo módulo (não por `if` solto) — a regra tem um lugar só", () => {
    const arvore = fonte(INBOUND);
    expect(posicoes(arvore, "reterPromessaDePassagem")).toHaveLength(1);
    const texto = readFileSync(join(RAIZ, INBOUND), "utf8");
    expect(texto).toContain("if (reterPromessaDePassagem(avisoDePassagemPendente, chain.code, body))");
  });
});

/**
 * `parada-apos-envio.ts` — o ramo #5525, sem teste até aqui.
 */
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

const NEUTRO = "Funcionamos de segunda a sexta, das 9h às 18h.";
const ENVIADA = { ok: true, status: "enviada", message_id: "m1" };
const VETADA_PELA_PASSAGEM = {
  ok: false,
  error: { code: "handoff_promise_without_handoff", message: "chame request_human_handoff" },
};

const envioVetado = (body: string, output: unknown) => ({
  toolName: "send_message",
  input: { body },
  output,
});
const envioFinal = (body: string) => ({
  toolName: "send_message",
  input: { body, encerra_turno: true },
  output: ENVIADA,
});

function para(passos: ReturnType<typeof passo>[], casoAberto = false): boolean {
  const parada = criarParadaAposEnvioFinal({
    handoffKeywords: [],
    casoAbertoNesteTurno: () => casoAberto,
    retornoAgendadoNesteTurno: () => false,
  });
  return parada({ steps: passos as never }) as boolean;
}

describe("#5525 item 3 — parada-apos-envio: a promessa vetada segura o laço", () => {
  it("NÃO para: promessa de passagem vetada no passo 1, envio neutro aceito e marcado no passo 2", () => {
    const passos = [
      passo([envioVetado(FRASE_DA_ISSUE, VETADA_PELA_PASSAGEM)]),
      passo([envioFinal(NEUTRO)]),
    ];
    // Sem este ramo o turno pararia aqui: o veto não é envio (`ok:false`), então
    // a trava não veria promessa nenhuma — e o modelo nunca chegaria ao passo em
    // que chama a tool, deixando o cliente com a promessa retida e sem passagem.
    expect(para(passos)).toBe(false);
  });

  it("o mesmo turno PARA quando o veto é de outra família (controle negativo do ramo)", () => {
    const outros = {
      ok: false,
      error: { code: "spinning", message: "repetido" },
    };
    const passos = [passo([envioVetado("Oi de novo", outros)]), passo([envioFinal(NEUTRO)])];
    expect(para(passos)).toBe(true);
  });

  it("depois da passagem, o veto antigo não segura mais o laço", () => {
    const handoffOk = {
      toolName: "request_human_handoff",
      input: {},
      output: { ok: true, status: "handed_off" },
    };
    const passos = [
      passo([envioVetado(FRASE_DA_ISSUE, VETADA_PELA_PASSAGEM)]),
      passo([handoffOk]),
      passo([envioFinal(NEUTRO)]),
    ];
    // `humanoAcionado` desliga o ramo: a promessa tem a ação que a cumpre.
    expect(para(passos)).toBe(true);
  });
});
