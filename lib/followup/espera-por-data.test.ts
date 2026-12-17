/**
 * A ESPERA QUE OBSERVA A DATA DO CARD (#5346).
 *
 * «Me chama em 15 dias» deixa de exigir três peças sincronizadas (campo de
 * data + condição `falta_para` + automação de data). O nó `wait` ganha o modo
 * `until_lead_date`: lê o campo a CADA tick em que passa pelo nó — o tick que
 * vence a espera É o tick que precede o envio, então a reavaliação no momento
 * do envio vem de graça do relógio do motor, não de um agendador paralelo.
 *
 * Os casos defendem a régua inteira:
 *  - data no futuro → adia até a meia-noite do dia-alvo no fuso da organização;
 *  - data no passado (ou hoje vencido) → segue na hora, sem esperar o resto;
 *  - campo vazio/ilegível → aresta `sem_data` quando ligada; senão a `always`
 *    na hora. Ausência NUNCA trava a inscrição;
 *  - remarcação → o tick seguinte relê e obedece a data NOVA, não a congelada;
 *  - publish → `key` obrigatória e, com o contexto dos funis, campo precisa
 *    existir como `type: 'date'`.
 *
 * Cada asserção de instante é em meia-noite LOCAL do dia-alvo (`instanteDe`),
 * nunca em 24 h cruas de relógio — é o mesmo erro que a condição por data
 * existe para evitar, e aqui vale igual: disparar cedo é o dano da issue.
 */

import { describe, expect, it } from "vitest";

import { waitConfigSchema, type FlowNode } from "./graph-schema";
import { alvoDaEsperaPorData } from "./condicao-por-data";
import { processNode } from "./node-handlers";
import { validateFlowForPublish } from "./validate-publish";

const clockEm = (iso: string) => () => new Date(iso);

/** Meio-dia UTC do dia 20 de novembro de 2026 = ~9h locais em São Paulo. */
const AGORA = "2026-11-20T15:00:00.000Z";
const FUSO = "America/Sao_Paulo";

function enrollment() {
  return {
    id: "enr-1",
    organization_id: "org-1",
    contact_id: "c-1",
    current_node_id: "w1",
    steps_taken: 1,
    status: "active" as const,
    timing_plan: null,
  };
}

function lead(com: Record<string, unknown> = {}, fuso: string | null = FUSO) {
  return { id: "c-1", stage_id: null, tags: [] as string[], custom_fields: com, fuso };
}

function noEsperaPorData(
  config: Partial<Extract<ReturnType<typeof waitConfigSchema.parse>, { mode: "until_lead_date" }>> & {
    mode: "until_lead_date";
  },
): FlowNode {
  return {
    id: "w1",
    type: "wait",
    label: "Retomar no dia",
    position: { x: 0, y: 0 },
    config: waitConfigSchema.parse(config),
  };
}

const arestaSempre = {
  id: "e1",
  source: "w1",
  target: "a1",
  condition: { type: "always" as const },
  priority: 0,
};
const arestaSemData = {
  id: "e2",
  source: "w1",
  target: "z9",
  condition: { type: "branch" as const, branch_id: "sem_data" },
  priority: 1,
};

// ─── a régua de calendário ────────────────────────────────────────────────

describe("alvoDaEsperaPorData — a meia-noite do dia-alvo no fuso", () => {
  it("lê ISO com hora e devolve o início do dia local", () => {
    const alvo = alvoDaEsperaPorData("2026-12-02", FUSO, 0)!;
    // Meia-noite de 02/12 em São Paulo = 03:00 UTC (GMT-3 em novembro/dezembro).
    expect(alvo.toISOString()).toBe("2026-12-02T03:00:00.000Z");
  });

  it("aceita o ISO com hora; a data à brasileira NÃO é lida (doutrina do módulo)", () => {
    expect(alvoDaEsperaPorData("2026-12-02T21:00:00Z", FUSO)!.toISOString()).toBe("2026-12-02T03:00:00.000Z");
    // `diaDoValor` só lê `YYYY-MM-DD` — a mesma régua da condição por data,
    // cuja doutrina é ausência/lixo não autorizarem nada. O `02/12/2026` do CSV
    // sai pela `sem_data` (comportamento declarado), nunca como 02/12.
    expect(alvoDaEsperaPorData("02/12/2026", FUSO)).toBeNull();
  });

  it("o offset é assinado como o gatilho de data: positivo = ANTES", () => {
    // "retomar 5 dias antes do casamento em 02/12" acorda em 27/11.
    expect(alvoDaEsperaPorData("2026-12-02", FUSO, 5)!.toISOString()).toBe("2026-11-27T03:00:00.000Z");
    // "cobrar 60 dias DEPOIS" acorda em 31/01 do ano seguinte.
    expect(alvoDaEsperaPorData("2026-12-02", FUSO, -60)!.toISOString()).toBe("2027-01-31T03:00:00.000Z");
  });

  it("data impossível ou texto que não é data devolve null", () => {
    expect(alvoDaEsperaPorData("2026-02-31", FUSO)).toBeNull();
    expect(alvoDaEsperaPorData("sem data ainda", FUSO)).toBeNull();
    expect(alvoDaEsperaPorData(undefined, FUSO)).toBeNull();
    expect(alvoDaEsperaPorData(null, FUSO)).toBeNull();
  });
});

// ─── o nó ─────────────────────────────────────────────────────────────────

describe("processNode — wait until_lead_date", () => {
  const no = noEsperaPorData({ mode: "until_lead_date", key: "retomar_em" });

  it("data futura ADIA até a meia-noite local do dia", () => {
    const r = processNode({
      node: no,
      edges: [arestaSempre],
      enrollment: enrollment(),
      lead: lead({ retomar_em: "2026-12-02" }),
      clock: clockEm(AGORA),
      waitElapsed: false,
    } as never);
    expect(r).toEqual({ kind: "wait", next_eval_at: new Date("2026-12-02T03:00:00.000Z") });
  });

  it("data no passado SEGUE na hora pela aresta sempre", () => {
    const r = processNode({
      node: no,
      edges: [arestaSempre],
      enrollment: enrollment(),
      lead: lead({ retomar_em: "2026-11-18" }),
      clock: clockEm(AGORA),
      waitElapsed: true,
    } as never);
    expect(r).toEqual({ kind: "advance", next_node_id: "a1", next_eval_at: new Date(AGORA) });
  });

  it("no tick em que a espera vence a data é RELIDA — remarcar para depois empurra", () => {
    // Antecipar a data NÃO acorda o lead antes: o motor só relê no tick
    // agendado, e nada acorda a espera quando o campo muda (limite conhecido).
    // O cliente pediu 02/12, o lead dormiu até lá, e no dia 01/12 a data virou
    // 20/12. O tick que ACORDARIA a espera não pode enviar: a data reavaliada
    // no instante da saída adia de novo. Este é o coração da issue.
    const r = processNode({
      node: no,
      edges: [arestaSempre],
      enrollment: enrollment(),
      lead: lead({ retomar_em: "2026-12-20" }),
      clock: clockEm("2026-12-01T15:00:00.000Z"),
      waitElapsed: true,
    } as never);
    expect(r).toEqual({ kind: "wait", next_eval_at: new Date("2026-12-20T03:00:00.000Z") });
  });

  it("campo vazio sai pela aresta sem_data quando ela existe", () => {
    const r = processNode({
      node: no,
      edges: [arestaSempre, arestaSemData],
      enrollment: enrollment(),
      lead: lead({ retomar_em: "" }),
      clock: clockEm(AGORA),
      waitElapsed: false,
    } as never);
    expect(r).toEqual({ kind: "advance", next_node_id: "z9", next_eval_at: new Date(AGORA) });
  });

  it("campo vazio SEM a aresta segue pela sempre — ausência não trava inscrição", () => {
    const r = processNode({
      node: no,
      edges: [arestaSempre],
      enrollment: enrollment(),
      lead: lead({}),
      clock: clockEm(AGORA),
      waitElapsed: false,
    } as never);
    expect(r).toEqual({ kind: "advance", next_node_id: "a1", next_eval_at: new Date(AGORA) });
  });

  it("data ilegível é tratada como sem data (null), não como 01/01/1970", () => {
    const r = processNode({
      node: no,
      edges: [arestaSempre, arestaSemData],
      enrollment: enrollment(),
      lead: lead({ retomar_em: "quando der" }),
      clock: clockEm(AGORA),
      waitElapsed: false,
    } as never);
    expect(r).toEqual({ kind: "advance", next_node_id: "z9", next_eval_at: new Date(AGORA) });
  });

  it("a resposta do lead corta a espera como no fixed (wokeEarly)", () => {
    const r = processNode({
      node: no,
      edges: [arestaSempre],
      enrollment: enrollment(),
      lead: lead({ retomar_em: "2026-12-02" }),
      clock: clockEm(AGORA),
      // #5759: a resposta chega na 1ª passada, antes de a espera estacionar — o
      // passo anterior foi um envio, então o wake corta a espera como sempre.
      waitElapsed: false,
      wokeEarly: true,
    } as never);
    expect(r).toEqual({ kind: "advance", next_node_id: "a1", next_eval_at: new Date(AGORA) });
  });

  it("immune_to_reply vale como no fixed: dorme em `dormente`", () => {
    const imune = noEsperaPorData({ mode: "until_lead_date", key: "retomar_em", immune_to_reply: true });
    const r = processNode({
      node: imune,
      edges: [arestaSempre],
      enrollment: enrollment(),
      lead: lead({ retomar_em: "2026-12-02" }),
      clock: clockEm(AGORA),
      waitElapsed: false,
    } as never);
    expect(r).toEqual({
      kind: "wait",
      next_eval_at: new Date("2026-12-02T03:00:00.000Z"),
      wake_status: "dormente",
    });
  });

  it("imune: a resposta na 1ª passada NÃO corta, a espera dorme até o dia (#5896)", () => {
    const imune = noEsperaPorData({ mode: "until_lead_date", key: "retomar_em", immune_to_reply: true });
    const r = processNode({
      node: imune,
      edges: [arestaSempre],
      enrollment: enrollment(),
      lead: lead({ retomar_em: "2026-12-02" }),
      clock: clockEm(AGORA),
      waitElapsed: false,
      wokeEarly: true,
    } as never);
    expect(r).toEqual({
      kind: "wait",
      next_eval_at: new Date("2026-12-02T03:00:00.000Z"),
      wake_status: "dormente",
    });
  });

  it("sem key definida é o mesmo que campo vazio", () => {
    const semChave = noEsperaPorData({ mode: "until_lead_date" });
    const r = processNode({
      node: semChave,
      edges: [arestaSempre, arestaSemData],
      enrollment: enrollment(),
      lead: lead({ retomar_em: "2026-12-02" }),
      clock: clockEm(AGORA),
      waitElapsed: false,
    } as never);
    expect(r).toEqual({ kind: "advance", next_node_id: "z9", next_eval_at: new Date(AGORA) });
  });

  it("não-regressão: fixed e smart passam byte a byte como antes", () => {
    const r = processNode({
      node: {
        id: "w1",
        type: "wait",
        label: "x",
        position: { x: 0, y: 0 },
        config: { mode: "fixed", duration_ms: 3_600_000 },
      } as FlowNode,
      edges: [arestaSempre],
      enrollment: enrollment(),
      lead: lead({ retomar_em: "2026-12-02" }),
      clock: clockEm(AGORA),
      waitElapsed: false,
    } as never);
    expect(r).toEqual({ kind: "wait", next_eval_at: new Date(new Date(AGORA).getTime() + 3_600_000) });
  });
});

// ─── o schema e o vocabulário do modo ─────────────────────────────────────

describe("waitConfigSchema — until_lead_date", () => {
  it("aceita o modo com key, offset assinado e horário", () => {
    const r = waitConfigSchema.safeParse({
      mode: "until_lead_date",
      key: "retomar_em",
      offset_dias: -60,
      ate_o_horario: { start: "09:00", end: "18:00", weekdays: [1, 2, 3, 4, 5] },
    });
    expect(r.success).toBe(true);
  });

  it("recusa offset fora de ±3650 e key maior que 60 (dedo no teclado)", () => {
    expect(waitConfigSchema.safeParse({ mode: "until_lead_date", key: "k", offset_dias: 4000 }).success).toBe(false);
    expect(waitConfigSchema.safeParse({ mode: "until_lead_date", key: "k".repeat(61) }).success).toBe(false);
  });

  it("a chave vazia SALVA no rascunho (mesma régua de lead_date.key)", () => {
    expect(waitConfigSchema.safeParse({ mode: "until_lead_date" }).success).toBe(true);
  });
});

// ─── o publish ────────────────────────────────────────────────────────────

describe("validatePublish — espera por data", () => {
  function grafo(config: Record<string, unknown>) {
    return {
      nodes: [
        { id: "t", type: "trigger", label: "t", position: { x: 0, y: 0 }, config: {} },
        { id: "w1", type: "wait", label: "espera", position: { x: 0, y: 0 }, config },
        { id: "a1", type: "action", label: "manda", position: { x: 0, y: 0 }, config: { mode: "text", body: "oi" } },
        { id: "z9", type: "end", label: "sem data", position: { x: 0, y: 0 }, config: { outcome: "custom" } },
        { id: "end", type: "end", label: "fim", position: { x: 0, y: 0 }, config: { outcome: "custom" } },
      ],
      edges: [
        { id: "e1", source: "t", target: "w1", condition: { type: "always" }, priority: 0 },
        { id: "e2", source: "w1", target: "a1", condition: { type: "always" }, priority: 0 },
        { id: "e3", source: "w1", target: "z9", condition: { type: "branch", branch_id: "sem_data" }, priority: 1 },
        { id: "e4", source: "a1", target: "end", condition: { type: "always" }, priority: 0 },
      ],
    } as never;
  }
  function codigos(r: ReturnType<typeof validateFlowForPublish>) {
    return r.ok ? [] : r.errors.map((e) => e.code);
  }

  it("recusa publicar sem campo escolhido", () => {
    expect(codigos(validateFlowForPublish(grafo({ mode: "until_lead_date" })))).toContain("campo_de_data_ausente");
  });

  it("recusa campo que não é data no funil quando o contexto informing os campos", () => {
    const r = validateFlowForPublish(
      grafo({ mode: "until_lead_date", key: "retomar_em" }),
      { camposDeData: new Set(["fim_teste"]) },
    );
    expect(codigos(r)).toContain("campo_de_data_inexistente");
  });

  it("aceita campo de data declarado, e sem contexto não confere existência", () => {
    expect(
      codigos(validateFlowForPublish(grafo({ mode: "until_lead_date", key: "retomar_em" }), { camposDeData: new Set(["retomar_em"]) })),
    ).not.toContain("campo_de_data_inexistente");
    expect(codigos(validateFlowForPublish(grafo({ mode: "until_lead_date", key: "retomar_em" })))).toEqual([]);
  });

  it("a espera por data não quebra ciclo sozinha (data vencida avança no mesmo tick)", () => {
    const g = {
      nodes: [
        { id: "t", type: "trigger", label: "t", position: { x: 0, y: 0 }, config: {} },
        { id: "a1", type: "action", label: "manda", position: { x: 0, y: 0 }, config: { mode: "text", body: "oi" } },
        { id: "w1", type: "wait", label: "espera", position: { x: 0, y: 0 }, config: { mode: "until_lead_date", key: "d" } },
        { id: "end", type: "end", label: "fim", position: { x: 0, y: 0 }, config: { outcome: "custom" } },
      ],
      edges: [
        { id: "e1", source: "t", target: "a1", condition: { type: "always" }, priority: 0 },
        { id: "e2", source: "a1", target: "w1", condition: { type: "always" }, priority: 0 },
        { id: "e3", source: "w1", target: "a1", condition: { type: "branch", branch_id: "sem_data" }, priority: 1 },
        { id: "e4", source: "w1", target: "end", condition: { type: "always" }, priority: 0 },
      ],
    } as never;
    expect(codigos(validateFlowForPublish(g))).toContain("cycle_without_wait");
  });
});
