/**
 * #5938 — o AVISO GENÉRICO de passagem também consulta o teto de respostas da conversa.
 *
 * ## O que este teste protege
 *
 * O teto anti-banimento (#4590, `tetoDeRespostasGate`) limita a N as respostas
 * automáticas de UMA conversa numa janela. Ele só vale onde é ARMADO
 * (`RunBeforeSendArgs.tetoDeRespostas`), e até aqui só dois caminhos armavam: o
 * `send_message` do turno de resposta e a fala retida do modelo (#5530, que
 * viaja nas `travas` do `corpo`).
 *
 * A cadeia do aviso de escalação (`avisarLeadDaEscalacao`) já passa pela MESMA
 * `runBeforeSend` — mas quando o aviso é a frase GENÉRICA do produto (sem fala
 * do modelo, `opts.corpo` ausente) nenhum `tetoDeRespostas` era entregue à
 * cadeia. O gate, desarmado, é no-op (`teto-de-respostas.ts`, `estado ===
 * undefined → pass`), e o aviso de passagem — que é uma RESPOSTA da IA, sai
 * pelo canal e conta em `messages` como qualquer outra — furava o teto como
 * N+1.
 *
 * ## Os dois cenários da issue, medidos aqui
 *
 *  1. **A conversa já está em N** (turnos anteriores encheram o teto). O modelo
 *     chama a passagem sem falar nada (`seq === 0`), o piso determinístico
 *     dispara, e o aviso genérico saía como N+1.
 *  2. **O teto vetou o 1º envio do turno.** O modelo chama a passagem mesmo
 *     assim; o aviso genérico saía como N+1 (4 mensagens com teto 3) e o
 *     desfecho dizia `avisado: true`.
 *
 * O conserto é na BORDA ÚNICA por onde passam todos os avisos de escalação
 * (`avisarLeadDaEscalacao`), não em cada chamador do turno: quem arma o teto é
 * a própria cadeia, com os MESMOS números que o turno resolve.
 *
 * ## O limite desta prova (declarado)
 *
 * `runAgentTurn` não tem seam de teste (precedente: `5530-fala-retida-respeita-
 * o-teto.test.ts`, `case-guardrail.test.ts`). O COMPORTAMENTO é medido pelas
 * peças reais que o turno encadeia (`runBeforeSend` com o gate real do teto e
 * `avisarLeadDaEscalacao` real, sobre um pool que conta como o banco conta). A
 * FIAÇÃO é medida na árvore sintática: a da borda na de `aviso-de-escalacao.ts`,
 * e a do turno na de `inbound-turn.ts` — todo objeto com `origem: tipoDeEnvio(`
 * tem de levar `tetoDeRespostasBase`, o padrão de instalação do teto.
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
    // Recorte da cadeia ao gate que decide este cenário. Ritmo, janela e LGPD
    // precisam de banco de verdade e não mudam a contagem.
    runBeforeSend: (args: Parameters<typeof real.runBeforeSend>[0]) =>
      real.runBeforeSend({
        ...args,
        rng: () => 0,
        sleep: async () => {},
        gates: [tetoDeRespostasGate],
      }),
  };
});

import { avisarLeadDaEscalacao } from "@/lib/agent-engine/agent/aviso-de-escalacao";
import { runBeforeSend, type RunBeforeSendArgs } from "@/lib/agent-engine/guardrails/before-send";

const N = 3;
const JANELA = 60;
const AGORA = new Date("2026-12-10T15:00:00.000Z");
const ids = {
  tenantId: "00000000-0000-4000-8000-000000000001",
  leadId: "00000000-0000-4000-8000-000000000002",
  conversationId: "00000000-0000-4000-8000-000000000003",
  channelSessionId: "00000000-0000-4000-8000-000000000004",
  jobId: "00000000-0000-4000-8000-000000000005",
};
const TETO = { conversationId: ids.conversationId, porConversa: N, janelaMinutos: JANELA };
const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never;

/**
 * A conversa, do jeito que o banco a entrega: cada envio que chega ao canal
 * vira uma linha `direction='outbound', sent_via='ai'` — exatamente o que
 * `contarRespostasAutomaticas` conta sob o lock do número. `tetoDaOrg` é o que
 * `resolverTetoDeRespostasDaOrganizacao` lê em `organizations.settings`.
 */
function conversa(jaNaJanela: number, tetoDaOrg: unknown = null) {
  const recebidas: string[] = [];
  const consulta = vi.fn(async (sql: string) => {
    if (sql.includes("as na_janela")) {
      return {
        rows: [{ na_janela: jaNaJanela + recebidas.length, mais_antiga: new Date(AGORA.getTime() - 600_000) }],
      };
    }
    if (sql.includes("anti_ban")) return { rows: [{ teto: tetoDaOrg }] };
    if (sql.includes("select locale from organizations")) return { rows: [{ locale: "pt-BR" }] };
    return { rows: [] as unknown[] };
  });
  const client = { query: consulta, release: vi.fn() };
  const pool = { connect: vi.fn(async () => client), query: consulta } as never;
  const entregar = async (body: string) => {
    recebidas.push(body);
    return { kind: "sent" as const, idempotencyKey: `k${recebidas.length}`, messageId: `m${recebidas.length}` };
  };
  return { pool, recebidas, total: () => jaNaJanela + recebidas.length, entregar };
}

/** O `send_message` do turno de resposta: teto ARMADO, como o turno arma. */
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

/**
 * O aviso GENÉRICO de passagem, do jeito que o `request_human_handoff` manda
 * quando o modelo não falou no turno (`seq === 0` → `decisao.piso`): sem
 * `corpo`, sem `travas` — é a frase do produto.
 */
function avisoGenerico(
  c: ReturnType<typeof conversa>,
  opts: { origem?: "resposta" | "disparo"; tetoDeRespostasBase?: { porConversa: number; janelaMinutos: number } } = {},
) {
  return avisarLeadDaEscalacao(c.pool, ids, {
    motivo: "pediu_humano",
    channel: { send: (input: { body: string }) => c.entregar(input.body) } as never,
    optedOutThisTurn: false,
    origem: opts.origem ?? "resposta",
    now: AGORA,
    log,
    // O turno entrega `deps.knobs.tetoDeRespostas` por esta borda; a instalação
    // medida na issue sobe com N=3.
    tetoDeRespostasBase: opts.tetoDeRespostasBase ?? { porConversa: N, janelaMinutos: JANELA },
  });
}

beforeEach(() => vi.clearAllMocks());

describe("#5938 — o aviso genérico de passagem conta no teto de respostas da conversa", () => {
  it("cenário 1: conversa já em N → o aviso genérico NÃO sai como N+1", async () => {
    const c = conversa(N);

    const desfecho = await avisoGenerico(c);

    expect(
      c.total(),
      `o cliente recebeu ${c.total()} respostas com teto ${N} (aviso de passagem como N+1)`,
    ).toBeLessThanOrEqual(N);
    expect(c.recebidas).toEqual([]);
    // O veto não é silêncio: ele volta ao chamador com o código do gate, que é o
    // que a Central traduz para "o cliente NÃO foi avisado, e por quê".
    expect(desfecho).toMatchObject({ avisado: false, porque: "teto_de_respostas" });
  });

  it("cenário 2: o teto vetou o 1º envio do turno → o aviso genérico também não sai", async () => {
    const c = conversa(N);

    // O modelo tentou falar: o teto vetou o `send_message` do turno.
    const primeiro = await sendMessage(c, "Já vou verificar isso para você.");
    expect(primeiro.status === "vetoed" ? primeiro.code : primeiro.status).toBe("teto_de_respostas");

    // Ele chama a passagem mesmo assim, sem ter falado (`seq === 0`).
    const desfecho = await avisoGenerico(c);

    expect(
      c.total(),
      `com o 1º envio vetado, o aviso ainda saiu: total ${c.total()} com teto ${N}`,
    ).toBe(N);
    expect(c.recebidas).toEqual([]);
    expect(desfecho).toMatchObject({ avisado: false, porque: "teto_de_respostas" });
  });

  it("controle: com folga no teto, o aviso genérico sai normalmente", async () => {
    const c = conversa(N - 2);

    const desfecho = await avisoGenerico(c);

    expect(desfecho).toEqual({ avisado: true });
    expect(c.recebidas).toHaveLength(1);
    expect(c.total()).toBe(N - 1);
  });

  it("controle: o N da ORGANIZAÇÃO manda — teto configurado em 2 cala o aviso na 3ª", async () => {
    // `organizations.settings.anti_ban.teto_de_respostas` é a fonte que a tela
    // grava; o aviso tem de ler a MESMA, não um default paralelo.
    const c = conversa(2, { por_conversa: 2, janela_minutos: JANELA });

    const desfecho = await avisoGenerico(c);

    expect(c.recebidas).toEqual([]);
    expect(desfecho).toMatchObject({ avisado: false, porque: "teto_de_respostas" });
  });

  it("controle: o padrão da INSTALAÇÃO (env) vale para quem não configurou a organização", async () => {
    // Instalação que sobe com `TETO_DE_RESPOSTAS_POR_CONVERSA` baixo: o aviso tem
    // de usar o MESMO número que o turno usou, senão o teto vale só no `send_message`.
    const c = conversa(2);

    const desfecho = await avisoGenerico(c, { tetoDeRespostasBase: { porConversa: 2, janelaMinutos: JANELA } });

    expect(c.recebidas).toEqual([]);
    expect(desfecho).toMatchObject({ avisado: false, porque: "teto_de_respostas" });
  });

  it("controle: aviso de DISPARO (follow-up) não entra no teto de RESPOSTAS", async () => {
    // O teto mede resposta a quem escreveu; retomada de follow-up fica de fora por
    // construção (`teto-de-respostas.ts`: "não conta disparo nem follow-up"). O
    // conserto não pode calar a escalação de um follow-up por uma conta que não é dela.
    const c = conversa(N);

    const desfecho = await avisoGenerico(c, { origem: "disparo" });

    expect(desfecho).toEqual({ avisado: true });
    expect(c.recebidas).toHaveLength(1);
  });
});

describe("#5938 — a fiação: o aviso arma o teto na BORDA ÚNICA, não em cada chamador", () => {
  const fonte = readFileSync(join(process.cwd(), "lib/agent-engine/agent/aviso-de-escalacao.ts"), "utf8");
  const arvore = ts.createSourceFile("aviso-de-escalacao.ts", fonte, ts.ScriptTarget.Latest, true);

  /** Todo objeto literal passado como argumento para `runBeforeSend({...})`. */
  function argsDaCadeia(): ts.ObjectLiteralExpression[] {
    const achados: ts.ObjectLiteralExpression[] = [];
    const visitar = (no: ts.Node): void => {
      if (
        ts.isCallExpression(no) &&
        ts.isIdentifier(no.expression) &&
        no.expression.text === "runBeforeSend"
      ) {
        const args = no.arguments[0];
        if (args !== undefined && ts.isObjectLiteralExpression(args)) achados.push(args);
      }
      ts.forEachChild(no, visitar);
    };
    visitar(arvore);
    return achados;
  }

  it("a cadeia do aviso entrega `tetoDeRespostas` ao runBeforeSend", () => {
    const args = argsDaCadeia();
    expect(args).toHaveLength(1);
    const trecho = args[0]!.getText();
    expect(trecho, "o aviso voltou a mandar sem consultar o teto").toMatch(/tetoDeRespostas\s*:/);
    expect(trecho).toMatch(/conversationId:\s*ids\.conversationId/);
  });

  it("todo aviso do turno leva o padrão de instalação do teto (`tetoDeRespostasBase`)", () => {
    // Sem isto, uma instalação com TETO_DE_RESPOSTAS_POR_CONVERSA no env teria
    // o aviso medido contra o padrão do produto e o `send_message` contra o env.
    const turno = readFileSync(join(process.cwd(), "lib/agent-engine/agent/inbound-turn.ts"), "utf8");
    const raiz = ts.createSourceFile("inbound-turn.ts", turno, ts.ScriptTarget.Latest, true);
    const semBase: string[] = [];
    let avisos = 0;
    const visitar = (no: ts.Node): void => {
      if (ts.isObjectLiteralExpression(no)) {
        const nomes = no.properties.map((p) => (p.name !== undefined && ts.isIdentifier(p.name) ? p.name.text : ""));
        const origem = no.properties.find(
          (p) => ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && p.name.text === "origem",
        );
        if (origem !== undefined && ts.isPropertyAssignment(origem) && origem.initializer.getText().startsWith("tipoDeEnvio(")) {
          avisos += 1;
          if (!nomes.includes("tetoDeRespostasBase")) {
            semBase.push(`linha ${raiz.getLineAndCharacterOfPosition(no.getStart()).line + 1}`);
          }
        }
      }
      ts.forEachChild(no, visitar);
    };
    visitar(raiz);
    expect(avisos).toBeGreaterThanOrEqual(5);
    expect(semBase, "aviso sem o padrão de instalação do teto").toEqual([]);
  });

  it("o teto é resolvido pela MESMA função do turno, e só quando o envio é resposta", () => {
    expect(fonte.match(/resolverTetoDeRespostasDaOrganizacao\(/g) ?? []).toHaveLength(1);
    expect(fonte).toMatch(/opts\.origem !== ['"]disparo['"][\s\S]{0,400}resolverTetoDeRespostasDaOrganizacao\(/);
  });
});
