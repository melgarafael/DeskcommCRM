import { describe, expect, it } from "vitest";

import { chaveDoMotivoDePerda } from "@/lib/leads/motivo-da-perda";

import { condicaoQueGoverna, desvioAntesDoEnvio } from "./condicao-antes-do-envio";
import { conditionCheckSchema, type FlowEdge, type FlowNode } from "./graph-schema";
import { evaluateCondition, type LeadFacts } from "./node-handlers";
import { CAMPOS_DA_CONDICAO, comparadoresDoCampo } from "./vocabulario";

/**
 * CONDIÇÃO PELO MOTIVO DA PERDA (#5350).
 *
 * A Repescagem dispara 90 dias depois da perda para todo mundo, e a única
 * barreira hoje é instrução de texto para a IA não enviar. Quem comprou com
 * outro corretor, quem procurava locação e quem nunca foi cliente recebem
 * mensagem comercial.
 *
 * O que estes testes prendem:
 *  1. o motivo PERMITIDO passa;
 *  2. o motivo BLOQUEADO barra;
 *  3. negócio ABERTO ou perdido SEM motivo não passa por NENHUM operador,
 *     inclusive «não é» — ausência não prova a negativa;
 *  4. a comparação é pela CHAVE do motivo: `price` e «Preço» são o mesmo
 *     motivo, porque o banco guarda as duas formas no mesmo campo;
 *  5. a condição é reavaliada no INSTANTE do envio: o motivo pode ser gravado
 *     (ou corrigido) durante os 90 dias de espera.
 */

const NOW = new Date("2026-10-15T12:00:00.000Z");
const BLOQUEADO = "Comprou com outro corretor";

function lead(overrides: Partial<LeadFacts> = {}): LeadFacts {
  return { lead_stage: null, tags: [], steps_taken: 0, last_outcome: null, ...overrides };
}

function condicao(overrides: {
  op: "eq" | "neq" | "contains" | "gte" | "lte";
  value: string;
}): Extract<FlowNode, { type: "condition" }> {
  return {
    id: "cond-1",
    type: "condition",
    label: "Motivo da perda",
    position: { x: 0, y: 0 },
    config: {
      combinator: "and",
      checks: [{ id: "r1", label: "motivo", field: "lost_reason", op: overrides.op, value: overrides.value }],
    },
  } as unknown as Extract<FlowNode, { type: "condition" }>;
}

describe("catalogo — a condição existe no vocabulário e no schema", () => {
  it("o campo aparece no catálogo, com «é» e «não é» oferecidos", () => {
    expect(CAMPOS_DA_CONDICAO.lost_reason.rotulo).toBe("Motivo da perda");
    const ops = comparadoresDoCampo("lost_reason").map((c) => c.op);
    expect(ops).toContain("eq");
    expect(ops).toContain("neq");
  });

  it("o schema aceita a regra e recusa operador de data nela", () => {
    expect(conditionCheckSchema.safeParse({ field: "lost_reason", op: "neq", value: BLOQUEADO }).success).toBe(true);
    expect(conditionCheckSchema.safeParse({ field: "lost_reason", op: "passou_ha", value: 3 }).success).toBe(false);
  });
});

describe("evaluateCondition — motivo permitido passa, motivo bloqueado barra", () => {
  it("motivo PERMITIDO passa (a Repescagem pode falar com quem só achou caro)", () => {
    const regra = condicao({ op: "eq", value: "Achou caro" });
    expect(evaluateCondition(regra.config, lead({ lost_reason: "Achou caro" }), NOW)).toBe(true);
  });

  it("motivo BLOQUEADO barra o envio no «não é» (o par da Repescagem)", () => {
    const perdeuParaConcorrente = lead({ lost_reason: BLOQUEADO });
    expect(evaluateCondition(condicao({ op: "neq", value: BLOQUEADO }).config, perdeuParaConcorrente, NOW)).toBe(false);
    expect(evaluateCondition(condicao({ op: "neq", value: "Achou caro" }).config, perdeuParaConcorrente, NOW)).toBe(true);
    // e quem PERGUNTA pelo motivo bloqueado o reconhece (o dado está lá, não é ausência)
    expect(evaluateCondition(condicao({ op: "eq", value: BLOQUEADO }).config, perdeuParaConcorrente, NOW)).toBe(true);
  });

  it("compara pela CHAVE: `price` gravado e «Preço» escolhido são o mesmo motivo", () => {
    expect(chaveDoMotivoDePerda("price")).toBe(chaveDoMotivoDePerda("Preço"));
    const regra = condicao({ op: "eq", value: "Preço" });
    expect(evaluateCondition(regra.config, lead({ lost_reason: "price" }), NOW)).toBe(true);
    // espaço e caixa não mudam o motivo
    expect(evaluateCondition(regra.config, lead({ lost_reason: "  preço " }), NOW)).toBe(true);
  });
});

describe("evaluateCondition — motivo AUSENTE não autoriza nada", () => {
  const aberto = lead({ lost_reason: null });
  const semMotivoGravado = lead({ lost_reason: "   " });
  const semCampo = lead();

  it.each([
    ["negócio aberto", aberto],
    ["perdido sem motivo gravado", semMotivoGravado],
    ["adaptador que não leu o campo", semCampo],
  ])("%s responde false no «é» E no «não é»", (_nome, fato) => {
    expect(evaluateCondition(condicao({ op: "eq", value: BLOQUEADO }).config, fato, NOW)).toBe(false);
    expect(evaluateCondition(condicao({ op: "neq", value: BLOQUEADO }).config, fato, NOW)).toBe(false);
  });

  it("regra em branco não vale para todos (o publish a recusa, o rascunho não a satisfaz)", () => {
    expect(evaluateCondition(condicao({ op: "neq", value: "" }).config, lead({ lost_reason: BLOQUEADO }), NOW)).toBe(
      false,
    );
    expect(evaluateCondition(condicao({ op: "eq", value: "   " }).config, lead({ lost_reason: BLOQUEADO }), NOW)).toBe(
      false,
    );
  });
});

describe("reavaliação no instante do envio — o motivo pode mudar durante a espera", () => {
  const ESPERA = {
    id: "wait-1",
    type: "wait",
    label: "90 dias",
    position: { x: 0, y: 0 },
    config: { mode: "fixed", duration_ms: 7_776_000_000 },
  } as unknown as FlowNode;
  const ENVIO = {
    id: "act-1",
    type: "action",
    label: "Repescagem",
    position: { x: 0, y: 0 },
    config: { mode: "text", body: "Ainda pensa no imóvel?" },
  } as unknown as FlowNode;
  const FIM = {
    id: "fim",
    type: "end",
    label: "Fim",
    position: { x: 0, y: 0 },
    config: { outcome: "exhausted" },
  } as unknown as FlowNode;

  function aresta(source: string, target: string, condition: FlowEdge["condition"]): FlowEdge {
    return { id: `${source}->${target}`, source, target, priority: 0, condition };
  }

  const NODES = [condicao({ op: "eq", value: "Achou caro" }) as FlowNode, ESPERA, ENVIO, FIM];
  const EDGES = [
    aresta("cond-1", "wait-1", { type: "cond_result", value: true }),
    aresta("cond-1", "fim", { type: "cond_result", value: false }),
    aresta("wait-1", "act-1", { type: "always" }),
  ];

  it("a condição de motivo governa o envio que está depois da espera", () => {
    expect(condicaoQueGoverna(NODES, EDGES, "act-1")?.condicao.id).toBe("cond-1");
  });

  it("motivo corrigido no meio da espera desvia o envio", () => {
    expect(desvioAntesDoEnvio(NODES, EDGES, "act-1", lead({ lost_reason: "Achou caro" }), NOW)).toBeNull();
    const desvio = desvioAntesDoEnvio(NODES, EDGES, "act-1", lead({ lost_reason: BLOQUEADO }), NOW);
    expect(desvio).not.toBeNull();
    expect(desvio?.agora).toBe(false);
    expect(desvio?.proximo).toBe("fim");
  });
});
