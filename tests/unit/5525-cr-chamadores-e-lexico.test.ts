/**
 * #5525 — CR do mantenedor, itens 1 e 2.
 *
 * ## Item 1 — o freio só vale para quem INFORMA o campo
 *
 * O freio de promessa-de-passagem nasceu para o turno de inbound (o corpo que o
 * MODELO escreveu). Com `handoffFeitoNesteTurno ?? false` na montagem do
 * contexto, ele passou a valer também para cinco chamadores que ninguém pediu —
 * e três deles não têm modelo no laço para reescrever:
 *
 *   - `approved-reply.ts` (resposta aprovada por uma pessoa): o veto vira
 *     `settle('failed')` e o texto que a PESSOA aprovou não sai;
 *   - o aviso de troca de agente do roteador e a pergunta do roteiro (texto
 *     cadastrado pelo dono) e o template: saem calados;
 *   - o follow-up: o passo determinístico morre.
 *
 * A bancada é a de `ajuste-de-estilo-no-envio.test.ts`: `runBeforeSend` DE
 * VERDADE, com pool falso, e `gates: [casePromiseGate]` porque o que se mede é
 * este gate — o contexto, porém, é o que o runner monta, que é exatamente o que
 * o mantenedor mediu ("com o contexto que `runBeforeSend` monta para quem não
 * informa os campos"). Só os campos que o `casePromiseGate` lê entram na tabela;
 * `approvedReply`/`isTemplate`/`resposta` decidem OUTROS gates e ficam de fora
 * para a bancada não precisar de banco.
 *
 * A tabela não pode mentir sobre o que cada chamador passa: o segundo `describe`
 * lê a ÁRVORE dos arquivos e compara com ela (com controle negativo — um
 * caminho que não casa nada também passaria verde).
 *
 * ## Item 2 — a frase da issue não passava
 *
 * "Vou passar seu pedido para atendimento humano, que vai avaliar..." saía com
 * `{ pass: true }` porque "atendimento" não estava em `TARGET_WORDS`. A saída
 * escolhida foi ESTENDER o léxico com o composto "atendimento humano" (e não
 * "atendimento" solto: "vou passar o horário de atendimento" viraria veto de
 * frase legítima). Por isso o `Closes #5525` continua — o caso literal da issue
 * está coberto, com a frase literal no teste.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type pg from "pg";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";

import {
  casePromiseGate,
  runBeforeSend,
  type RunBeforeSendArgs,
} from "@/lib/agent-engine/guardrails/before-send";
import { detectHumanHandoffPromise } from "@/lib/agent-engine/guardrails/human-promise";

const RAIZ = process.cwd();

/** A frase com que o mantenedor mediu o vazamento do freio para os chamadores. */
const FRASE_DE_PASSAGEM = "Vou te transferir para o setor financeiro, um momento.";

/** A frase LITERAL da #5525 (a que ele mediu passando com `{ pass: true }`). */
const FRASE_DA_ISSUE = "Vou passar seu pedido para atendimento humano, que vai avaliar a sua situacao.";

/** Pool falso no molde de `ajuste-de-estilo-no-envio.test.ts`: nada de banco. */
function poolFalso(): pg.Pool {
  const client = {
    query: vi.fn(async () => ({ rows: [] as unknown[] })),
    release: vi.fn(),
  };
  const pool = {
    connect: vi.fn(async () => client),
    query: vi.fn(async () => ({ rows: [] as unknown[] })),
  };
  return pool as unknown as pg.Pool;
}

/**
 * O argumento do `runBeforeSend`, com o mesmo esqueleto da bancada do repo.
 * `gates: [casePromiseGate]` isola o gate medido: os outros exigiriam janela,
 * pacing, disclosure e LGPD — nada disso participa do freio de passagem.
 */
function argsDoEnvio(extras: Partial<RunBeforeSendArgs> = {}): RunBeforeSendArgs {
  return {
    pool: poolFalso(),
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never,
    tenantId: "00000000-0000-4000-8000-000000000001",
    leadId: "00000000-0000-4000-8000-000000000002",
    jobId: "00000000-0000-4000-8000-000000000003",
    channelSessionId: "00000000-0000-4000-8000-000000000004",
    body: FRASE_DE_PASSAGEM,
    optedOutThisTurn: false,
    crmDailyLimit: null,
    now: new Date("2026-12-09T12:00:00.000Z"),
    rng: () => 0,
    sleep: async () => {},
    gates: [casePromiseGate],
    send: async () => ({ kind: "sent", idempotencyKey: "k", messageId: "m" }),
    ...extras,
  } as RunBeforeSendArgs;
}

type Caso = {
  /** Nome do chamador, como o mantenedor o listou no CR. */
  chamador: string;
  /** `arquivo:linha` do call site, para a tabela não virar prosa. */
  onde: string;
  /** Os campos que ESTE chamador informa e que o `casePromiseGate` lê. */
  campos: Partial<RunBeforeSendArgs>;
  /** Corpo medido — o mesmo do CR para os cinco, a frase da issue no de inbound. */
  corpo: string;
  veredito: "veta" | "passa";
};

const TABELA: readonly Caso[] = [
  {
    chamador: "turno de inbound, casos desligados, sem passagem no turno",
    onde: "lib/agent-engine/agent/inbound-turn.ts:5911/5926 (beforeSendArgs)",
    campos: { casesEnabled: false, handoffFeitoNesteTurno: false, enforceInternalVocabulary: true },
    corpo: FRASE_DE_PASSAGEM,
    veredito: "veta",
  },
  {
    chamador: "turno de inbound, passagem JÁ feita no turno (passouParaAEquipe)",
    onde: "lib/agent-engine/agent/inbound-turn.ts:5926",
    campos: { casesEnabled: false, handoffFeitoNesteTurno: true, enforceInternalVocabulary: true },
    corpo: FRASE_DE_PASSAGEM,
    veredito: "passa",
  },
  {
    chamador: "resposta aprovada por uma pessoa",
    onde: "lib/agent-engine/agent/approved-reply.ts:91-123",
    campos: { resposta: true },
    corpo: FRASE_DE_PASSAGEM,
    veredito: "passa",
  },
  {
    chamador: "aviso de escalação (o sistema avisa quem pediu pessoa)",
    onde: "lib/agent-engine/agent/aviso-de-escalacao.ts:189-220",
    campos: { handoffFeitoNesteTurno: true, enforceSpinning: false, enforceCommercialRestriction: false },
    corpo: FRASE_DE_PASSAGEM,
    veredito: "passa",
  },
  {
    chamador: "follow-up (passo determinístico)",
    onde: "lib/agent-engine/agent/followup-turn.ts:2023",
    campos: { crmDailyLimit: null },
    corpo: FRASE_DE_PASSAGEM,
    veredito: "passa",
  },
  {
    chamador: "pergunta do roteiro",
    onde: "lib/agent-engine/agent/inbound-turn.ts:8419",
    campos: { resposta: true, enforceSpinning: false },
    corpo: FRASE_DE_PASSAGEM,
    veredito: "passa",
  },
  {
    chamador: "aviso de troca de agente do roteador (texto do dono)",
    onde: "lib/agent-engine/agent/inbound-turn.ts:7711",
    campos: { enforceCommercialRestriction: false, enforceSpinning: false },
    corpo: FRASE_DE_PASSAGEM,
    veredito: "passa",
  },
  {
    chamador: "template",
    onde: "lib/agent-engine/agent/inbound-turn.ts:5210",
    campos: { isTemplate: true },
    corpo: FRASE_DE_PASSAGEM,
    veredito: "passa",
  },
];

async function veredito(caso: Caso): Promise<{ status: string; code: string | null }> {
  const r = await runBeforeSend(argsDoEnvio({ ...caso.campos, body: caso.corpo }));
  return r.status === "vetoed" ? { status: r.status, code: r.code } : { status: r.status, code: null };
}

describe("#5525 item 1 — a tabela dos chamadores de runBeforeSend", () => {
  it.each(TABELA.map((c) => [`${c.chamador} → ${c.veredito} (${c.onde})`, c] as const))(
    "%s",
    async (_nome, caso) => {
      const r = await veredito(caso);
      if (caso.veredito === "veta") {
        expect(r.status).toBe("vetoed");
        expect(r.code).toBe("handoff_promise_without_handoff");
      } else {
        // O que o CR mediu era `{ pass:false, code:"handoff_promise_without_handoff" }`
        // nos cinco — na resposta aprovada isso vira `settle('failed')` e o texto
        // que uma pessoa aprovou não sai.
        expect(r.code).not.toBe("handoff_promise_without_handoff");
        expect(r.status).toBe("sent");
      }
    },
  );

  it("a resposta aprovada SAI: a mesma frase, sem os campos do turno, chega ao canal", async () => {
    let enviado: string | null = null;
    const r = await runBeforeSend(
      argsDoEnvio({
        ...TABELA[2]!.campos,
        body: FRASE_DE_PASSAGEM,
        send: async (body: string) => {
          enviado = body;
          return { kind: "sent", idempotencyKey: "k", messageId: "m" };
        },
      }),
    );
    expect(r.status).toBe("sent");
    expect(enviado).toBe(FRASE_DE_PASSAGEM);
  });
});

describe("#5525 item 2 — a frase literal da issue", () => {
  it("o detector já a reconhece como promessa de PASSAGEM (léxico estendido)", () => {
    expect(detectHumanHandoffPromise(FRASE_DA_ISSUE)).toBe(true);
  });

  it("no turno de inbound (o único que informa o campo), a frase da issue é VETADA", async () => {
    const r = await runBeforeSend(
      argsDoEnvio({
        casesEnabled: false,
        handoffFeitoNesteTurno: false,
        enforceInternalVocabulary: true,
        body: FRASE_DA_ISSUE,
      }),
    );
    expect(r.status).toBe("vetoed");
    expect(r.status === "vetoed" && r.code).toBe("handoff_promise_without_handoff");
  });

  it("ainda passa a fala LEGÍTIMA que só usa a palavra 'atendimento' como serviço", async () => {
    // Controle negativo do léxico: "atendimento" solto entrou como composto
    // justamente para não vetar quem informa horário de atendimento.
    const r = await runBeforeSend(
      argsDoEnvio({
        casesEnabled: false,
        handoffFeitoNesteTurno: false,
        enforceInternalVocabulary: false,
        body: "Vou passar o horário de atendimento para você: de segunda a sexta, das 9h às 18h.",
      }),
    );
    expect(r.status === "vetoed" ? r.code : null).not.toBe("handoff_promise_without_handoff");
  });
});

/**
 * A TABELA NÃO PODE MENTIR SOBRE O CÓDIGO.
 *
 * Sem esta parte, alguém muda um chamador amanhã, a tabela continua descrevendo
 * o passado e o teste segue verde medindo um mundo que não existe. Aqui se lê a
 * ÁRVORE dos arquivos (não o texto solto, que casaria com comentário) e se
 * compara com o que a tabela afirma: QUEM informa `handoffFeitoNesteTurno`.
 */
function chamadasDeRunBeforeSend(relativo: string): string[] {
  const caminho = join(RAIZ, relativo);
  const fonte = ts.createSourceFile(
    caminho,
    readFileSync(caminho, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const achadas: string[] = [];
  const visitar = (no: ts.Node): void => {
    if (ts.isCallExpression(no) && no.expression.getText(fonte) === "runBeforeSend") {
      achadas.push(no.arguments.map((a) => a.getText(fonte)).join(", "));
    }
    ts.forEachChild(no, visitar);
  };
  visitar(fonte);
  return achadas;
}

function objetoBeforeSendArgs(relativo: string): string {
  const caminho = join(RAIZ, relativo);
  const fonte = ts.createSourceFile(
    caminho,
    readFileSync(caminho, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  let achado = "";
  const visitar = (no: ts.Node): void => {
    if (
      ts.isVariableDeclaration(no) &&
      ts.isIdentifier(no.name) &&
      no.name.text === "beforeSendArgs" &&
      no.initializer !== undefined
    ) {
      achado = no.initializer.getText(fonte);
    }
    ts.forEachChild(no, visitar);
  };
  visitar(fonte);
  return achado;
}

/** Chamadores que NÃO podem informar o campo (o freio não é deles). */
const NAO_INFORMAM = [
  "lib/agent-engine/agent/approved-reply.ts",
  "lib/agent-engine/agent/followup-turn.ts",
  "lib/agent-engine/agent/meet-delivery.ts",
];

describe("#5525 item 1 — quem informa o campo no código, medido na árvore", () => {
  it.each(NAO_INFORMAM)("%s não informa handoffFeitoNesteTurno em nenhuma chamada", (arquivo) => {
    const chamadas = chamadasDeRunBeforeSend(arquivo);
    // Controle negativo: se o caminho/parse falhar, a lista vem vazia e o teste
    // abaixo passaria sem medir nada.
    expect(chamadas.length).toBeGreaterThan(0);
    for (const chamada of chamadas) {
      expect(chamada).not.toContain("handoffFeitoNesteTurno");
    }
  });

  it("o apresentador do catálogo chama por seam (`beforeSend` injetado) e não informa o campo", () => {
    // Aqui não existe chamada direta: `executor-de-apresentacao.ts` usa
    // `args.contracts?.beforeSend ?? runBeforeSend`. A ausência do campo no
    // arquivo é o que o mantém fora do freio.
    const texto = readFileSync(join(RAIZ, "lib/catalogo/executor-de-apresentacao.ts"), "utf8");
    expect(texto).toContain("beforeSend");
    expect(texto).not.toContain("handoffFeitoNesteTurno");
  });

  it("aviso-de-escalacao informa true — a passagem é a linha seguinte dele", () => {
    const chamadas = chamadasDeRunBeforeSend("lib/agent-engine/agent/aviso-de-escalacao.ts");
    expect(chamadas).toHaveLength(1);
    expect(chamadas[0]).toContain("handoffFeitoNesteTurno: true");
  });

  it("no turno de inbound, só o beforeSendArgs informa o campo — e ele informa", () => {
    const doTurno = objetoBeforeSendArgs("lib/agent-engine/agent/inbound-turn.ts");
    expect(doTurno).toContain("handoffFeitoNesteTurno: passouParaAEquipe");

    const chamadas = chamadasDeRunBeforeSend("lib/agent-engine/agent/inbound-turn.ts");
    // 7 call sites hoje (template, envio do modelo, dois re-runs do fail-safe,
    // aviso de troca de agente, pergunta do roteiro e a cobrança pedida pelo agente,
    // que é texto do sistema como o template: ADR-0009). O número existe para o
    // teste reprovar se alguém acrescentar um caminho novo sem olhar o freio.
    expect(chamadas).toHaveLength(7);
    for (const chamada of chamadas) {
      // Quem informa o campo o herda do objeto do turno; os textos do roteador e
      // o template não o informam — e é isso que os mantém fora do freio.
      if (chamada.includes("handoffFeitoNesteTurno")) expect(chamada).toContain("beforeSendArgs");
    }
    // O envio do modelo passa o objeto inteiro; os dois re-runs do fail-safe
    // espalham o mesmo objeto e só trocam o estado do caso.
    expect(chamadas).toContain("beforeSendArgs");
    expect(chamadas.filter((c) => c.includes("...beforeSendArgs"))).toHaveLength(2);
  });
});
