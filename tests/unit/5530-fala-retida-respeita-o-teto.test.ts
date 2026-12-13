/**
 * #5530 — a fala retida do modelo NÃO fura o teto anti-banimento de respostas por conversa.
 *
 * ## O que este teste protege
 *
 * O teto (#4590, `tetoDeRespostasGate`) limita a N as respostas automáticas de uma
 * conversa numa janela. Ele só vale onde é ARMADO: `RunBeforeSendArgs.tetoDeRespostas`.
 * O `send_message` do turno de resposta arma. A cadeia do aviso de escalação
 * (`avisarLeadDaEscalacao`) não armava — e o #5530 passou a mandar por ela um corpo
 * do MODELO: a promessa de passagem que o `casePromiseGate` reteve.
 *
 * O cenário, medido aqui com a cadeia real: a conversa está em N-1; o modelo promete
 * a passagem sem chamar a tool (vetada e retida, a conta fica em N-1); manda outra
 * mensagem (sai — N); chama `request_human_handoff` → a fala retida sai como N+1.
 *
 * ## Por que merece catraca
 *
 * A perda é SILENCIOSA. O braço do teto na fala retida é uma propriedade a mais num
 * objeto que outro teste já fixa por texto literal; um merge que reescreva a chamada
 * de volta para `travas: await travasDoCorpoDoModelo()` compila, passa no
 * typecheck e em todo o resto da suíte — e o cliente recebe a N+1 sem ninguém ver.
 *
 * ## O limite desta prova (declarado)
 *
 * `runAgentTurn` não tem seam de teste (precedente: `case-guardrail.test.ts`,
 * `5525-cr-retencao-e-parada.test.ts`). O COMPORTAMENTO é medido pelas peças reais
 * que o turno encadeia (`runBeforeSend` com o gate real do teto e o `casePromiseGate`
 * real, a retenção real, `avisarLeadDaEscalacao` real); a FIAÇÃO no turno é medida
 * na árvore sintática de `inbound-turn.ts`, que é onde ela mora.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import ts from "typescript";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as BeforeSend from "@/lib/agent-engine/guardrails/before-send";

vi.mock("@/lib/agent-engine/guardrails/before-send", async (original) => {
  const real = await original<typeof BeforeSend>();
  const { tetoDeRespostasGate } = await import("@/lib/agent-engine/agent/teto-de-respostas");
  return {
    ...real,
    // Recorte da cadeia aos dois gates que decidem este cenário. Os de ritmo, janela
    // e LGPD precisam de banco de verdade e não mudam a contagem.
    runBeforeSend: (args: Parameters<typeof real.runBeforeSend>[0]) =>
      real.runBeforeSend({
        ...args,
        rng: () => 0,
        sleep: async () => {},
        gates: [tetoDeRespostasGate, real.casePromiseGate],
      }),
  };
});

import {
  avisarLeadDaEscalacao,
  type TravasDoCorpoDoModelo,
} from "@/lib/agent-engine/agent/aviso-de-escalacao";
import {
  criarAvisoDePassagemPendente,
  decidirAvisoAntesDaPassagem,
  reterPromessaDePassagem,
} from "@/lib/agent-engine/agent/aviso-de-passagem-pendente";
import { runBeforeSend, type RunBeforeSendArgs } from "@/lib/agent-engine/guardrails/before-send";

const N = 3;
const AGORA = new Date("2026-12-09T15:00:00.000Z");
const ids = {
  tenantId: "00000000-0000-4000-8000-000000000001",
  leadId: "00000000-0000-4000-8000-000000000002",
  conversationId: "00000000-0000-4000-8000-000000000003",
  channelSessionId: "00000000-0000-4000-8000-000000000004",
  jobId: "00000000-0000-4000-8000-000000000005",
};
const TETO = { conversationId: ids.conversationId, porConversa: N, janelaMinutos: 60 };
const PROMESSA = "Vou passar seu pedido para atendimento humano, que vai avaliar a sua situacao.";
/** A frase do aviso que o tenant configurou (`ai_agents.config.aviso_de_handoff`). */
const FRASE_DO_TENANT = "Só um instante que já te retorno por aqui.";
const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never;

/**
 * A conversa: cada envio que chega ao canal vira uma linha `sent_via = 'ai'`, que é
 * exatamente o que `contarRespostasAutomaticas` conta sob o lock do número.
 */
function conversa(jaNaJanela: number) {
  const recebidas: string[] = [];
  const consulta = vi.fn(async (sql: string) =>
    sql.includes("as na_janela")
      ? { rows: [{ na_janela: jaNaJanela + recebidas.length, mais_antiga: new Date(AGORA.getTime() - 600_000) }] }
      : { rows: [] as unknown[] },
  );
  const client = { query: consulta, release: vi.fn() };
  const pool = { connect: vi.fn(async () => client), query: consulta } as never;
  const entregar = async (body: string) => {
    recebidas.push(body);
    return { kind: "sent" as const, idempotencyKey: `k${recebidas.length}`, messageId: `m${recebidas.length}` };
  };
  return { pool, recebidas, total: () => jaNaJanela + recebidas.length, entregar };
}

/** O `send_message` do turno de resposta: teto ARMADO, casos desligados, tool ainda não chamada. */
function sendMessage(c: ReturnType<typeof conversa>, body: string) {
  return runBeforeSend({
    pool: c.pool,
    log,
    tenantId: ids.tenantId,
    leadId: ids.leadId,
    jobId: ids.jobId,
    channelSessionId: ids.channelSessionId,
    body,
    optedOutThisTurn: false,
    resposta: true,
    tetoDeRespostas: TETO,
    casesEnabled: false,
    handoffFeitoNesteTurno: false,
    enforceInternalVocabulary: true,
    crmDailyLimit: null,
    now: AGORA,
    send: (b: string) => c.entregar(b),
  } as RunBeforeSendArgs);
}

/** As travas que o turno entrega à fala retida — com o teto armado, como o conserto faz. */
const TRAVAS: TravasDoCorpoDoModelo = {
  enforceInternalVocabulary: true,
  enforceClinicalClaim: false,
  enforceCommercialRestriction: false,
  tetoDeRespostas: TETO,
};

/** O `execute` de `request_human_handoff`: decide e manda o que sai antes da passagem. */
async function passagem(
  c: ReturnType<typeof conversa>,
  pendente: ReturnType<typeof criarAvisoDePassagemPendente>,
  jaFalou: boolean,
  fraseConfigurada: string | null = null,
) {
  const decisao = decidirAvisoAntesDaPassagem(pendente, jaFalou, fraseConfigurada);
  if (decisao.corpoRetido === null) return null;
  return avisarLeadDaEscalacao(c.pool, ids, {
    motivo: "pediu_humano",
    channel: { send: (input: { body: string }) => c.entregar(input.body) } as never,
    optedOutThisTurn: false,
    origem: "resposta",
    now: AGORA,
    log,
    corpo: { texto: decisao.corpoRetido, travas: TRAVAS },
  });
}

/** Um pendente já com corpo (para reusar `passagem` depois de uma decisão feita no teste). */
function criarPendenteCom(corpo: string | null) {
  const pendente = criarAvisoDePassagemPendente();
  pendente.corpo = corpo;
  return pendente;
}

beforeEach(() => vi.clearAllMocks());

describe("#5530 — a fala retida conta no teto de respostas da conversa", () => {
  it("N-1 → promessa retida → envio neutro (N) → passagem: a fala retida NÃO sai como N+1", async () => {
    const c = conversa(N - 1);
    const pendente = criarAvisoDePassagemPendente();

    const promessa = await sendMessage(c, PROMESSA);
    expect(promessa.status === "vetoed" ? promessa.code : promessa.status).toBe("handoff_promise_without_handoff");
    expect(reterPromessaDePassagem(pendente, promessa.status === "vetoed" ? promessa.code : undefined, PROMESSA)).toBe(true);

    expect((await sendMessage(c, "Anotei o seu pedido aqui.")).status).toBe("sent");
    expect(c.total()).toBe(N);

    const desfecho = await passagem(c, pendente, true);
    expect(c.total(), `o cliente recebeu ${c.total()} respostas com teto ${N}`).toBeLessThanOrEqual(N);
    expect(desfecho).toMatchObject({ avisado: false, porque: "teto_de_respostas" });
  });

  it("controle: com saldo, a fala retida sai (o teto não cala a promessa que cabe)", async () => {
    const c = conversa(N - 2);
    const pendente = criarAvisoDePassagemPendente();
    const promessa = await sendMessage(c, PROMESSA);
    reterPromessaDePassagem(pendente, promessa.status === "vetoed" ? promessa.code : undefined, PROMESSA);
    expect((await sendMessage(c, "Anotei o seu pedido aqui.")).status).toBe("sent");

    expect(await passagem(c, pendente, true)).toEqual({ avisado: true });
    expect(c.recebidas).toEqual(["Anotei o seu pedido aqui.", PROMESSA]);
    expect(c.total()).toBe(N);
  });

  it("com frase configurada, a frase do tenant ocupa o lugar da fala retida e TAMBÉM respeita o teto", async () => {
    const c = conversa(N - 1);
    const pendente = criarAvisoDePassagemPendente();
    const promessa = await sendMessage(c, PROMESSA);
    reterPromessaDePassagem(pendente, promessa.status === "vetoed" ? promessa.code : undefined, PROMESSA);
    expect((await sendMessage(c, "Anotei o seu pedido aqui.")).status).toBe("sent");

    const desfecho = await passagem(c, pendente, true, FRASE_DO_TENANT);
    expect(c.total(), `o cliente recebeu ${c.total()} respostas com teto ${N}`).toBeLessThanOrEqual(N);
    expect(desfecho).toMatchObject({ avisado: false, porque: "teto_de_respostas" });
  });

  it("controle: com saldo e frase configurada, o cliente lê a frase do tenant, nunca a fala do modelo", async () => {
    const c = conversa(N - 2);
    const pendente = criarAvisoDePassagemPendente();
    const promessa = await sendMessage(c, PROMESSA);
    reterPromessaDePassagem(pendente, promessa.status === "vetoed" ? promessa.code : undefined, PROMESSA);
    expect((await sendMessage(c, "Anotei o seu pedido aqui.")).status).toBe("sent");

    expect(await passagem(c, pendente, true, FRASE_DO_TENANT)).toEqual({ avisado: true });
    expect(c.recebidas).toEqual(["Anotei o seu pedido aqui.", FRASE_DO_TENANT]);
  });

  it("com frase configurada e o modelo calado (seq 0), a decisão arma o piso de reserva e a frase sai uma vez", async () => {
    const c = conversa(N - 1);
    const pendente = criarAvisoDePassagemPendente();
    const promessa = await sendMessage(c, PROMESSA);
    reterPromessaDePassagem(pendente, promessa.status === "vetoed" ? promessa.code : undefined, PROMESSA);

    // O que o `execute` faz: a frase no lugar da retida; o piso só se ela não saiu.
    const decisao = decidirAvisoAntesDaPassagem(pendente, false, FRASE_DO_TENANT);
    expect(decisao).toEqual({ corpoRetido: FRASE_DO_TENANT, piso: true, daFraseConfigurada: true });
    const desfecho = await passagem(c, criarPendenteCom(decisao.corpoRetido), false, FRASE_DO_TENANT);
    expect(desfecho).toEqual({ avisado: true });
    expect(c.recebidas).toEqual([FRASE_DO_TENANT]);
  });

  it("controle: o mesmo pool e o mesmo teto vetam o send_message na N+1 (a sonda conta de verdade)", async () => {
    const c = conversa(N);
    const veto = await sendMessage(c, "Mais uma coisa.");
    expect(veto.status === "vetoed" ? veto.code : veto.status).toBe("teto_de_respostas");
    expect(c.recebidas).toEqual([]);
  });
});

describe("#5530 — a fiação: a fala retida recebe o MESMO teto do send_message", () => {
  const fonte = readFileSync(join(process.cwd(), "lib/agent-engine/agent/inbound-turn.ts"), "utf8");
  const arvore = ts.createSourceFile("inbound-turn.ts", fonte, ts.ScriptTarget.Latest, true);

  /** O objeto literal passado como `corpo:` na chamada de `avisarLeadDaEscalacao`. */
  function corposDoAviso(): ts.ObjectLiteralExpression[] {
    const achados: ts.ObjectLiteralExpression[] = [];
    const visitar = (no: ts.Node): void => {
      if (
        ts.isCallExpression(no) &&
        ts.isIdentifier(no.expression) &&
        no.expression.text === "avisarLeadDaEscalacao"
      ) {
        const opts = no.arguments[2];
        if (opts !== undefined && ts.isObjectLiteralExpression(opts)) {
          for (const p of opts.properties) {
            if (ts.isPropertyAssignment(p) && p.name.getText() === "corpo" && ts.isObjectLiteralExpression(p.initializer)) {
              achados.push(p.initializer);
            }
          }
        }
      }
      ts.forEachChild(no, visitar);
    };
    visitar(arvore);
    return achados;
  }

  it("a única chamada com corpo do modelo arma `tetoDeRespostas` nas travas", () => {
    const corpos = corposDoAviso();
    expect(corpos).toHaveLength(1);
    const travas = corpos[0]!.properties.find((p) => p.name?.getText() === "travas");
    expect(travas, "a chamada perdeu as travas").toBeDefined();
    expect(travas!.getText()).toMatch(/tetoDeRespostas\s*:/);
  });

  it("send_message e a fala retida resolvem o teto pela MESMA função", () => {
    expect(fonte.match(/const tetoDoTurnoDeResposta = /g) ?? []).toHaveLength(1);
    expect(fonte.match(/await tetoDoTurnoDeResposta\(\)/g) ?? []).toHaveLength(2);
  });
});
