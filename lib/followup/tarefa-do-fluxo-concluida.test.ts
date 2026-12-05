import { describe, expect, it } from "vitest";

import { statusDasTarefasPorNo } from "./engine";
import { conditionCheckSchema, type FlowGraph } from "./graph-schema";
import { validateFlowForPublish } from "./validate-publish";
import { evaluateCondition, type LeadFacts } from "./node-handlers";

/**
 * #5345 — «a tarefa criada por este fluxo foi concluída?».
 *
 * O nó `internal_task` cria a tarefa de ligar e o fluxo não tinha como saber se
 * ela foi feita: a mensagem do dia 6 saía mesmo para quem já tinha sido
 * atendido por telefone. A condição responde SIM/NÃO sobre a tarefa que ESTE
 * fluxo criou, pelo vínculo gravado em `crm_tasks.followup_enrollment_id` (FK
 * para a execução) e `crm_tasks.followup_node_id` (o nó do grafo).
 *
 * Os TRÊS estados que o produto precisa distinguir:
 *
 *   - sem tarefa  → FALSO nos dois sentidos (ausência não autoriza envio);
 *   - pendente    → "sim" FALSO, "não" VERDADEIRO (a ligação não aconteceu);
 *   - concluída   → "sim" VERDADEIRO, "não" FALSO (a cobrança não sai).
 */
const NO = "ligar-dia-3";
const AGORA = new Date("2026-11-28T12:00:00.000Z");

function fatos(tarefas: Record<string, string> | null): LeadFacts {
  return { lead_stage: null, tags: [], steps_taken: 3, last_outcome: null, tarefas_do_fluxo: tarefas };
}

function regra(value: "sim" | "nao", key = NO) {
  return {
    combinator: "and" as const,
    checks: [{ field: "task_status" as const, op: "eq" as const, value, key }],
  };
}

describe("condição «a tarefa criada por este fluxo foi concluída» (#5345)", () => {
  it("sem tarefa não passa em nenhum dos dois sentidos", () => {
    expect(evaluateCondition(regra("sim"), fatos({}), AGORA)).toBe(false);
    expect(evaluateCondition(regra("nao"), fatos({}), AGORA)).toBe(false);
    // Nem quando a leitura não aconteceu: não medido não decide.
    expect(evaluateCondition(regra("nao"), fatos(null), AGORA)).toBe(false);
  });

  it("pendente: a ligação ainda não aconteceu, então «não está concluída» vale", () => {
    expect(evaluateCondition(regra("sim"), fatos({ [NO]: "pending" }), AGORA)).toBe(false);
    expect(evaluateCondition(regra("nao"), fatos({ [NO]: "pending" }), AGORA)).toBe(true);
  });

  it("concluída: a mensagem do dia 6 não sai", () => {
    expect(evaluateCondition(regra("sim"), fatos({ [NO]: "done" }), AGORA)).toBe(true);
    expect(evaluateCondition(regra("nao"), fatos({ [NO]: "done" }), AGORA)).toBe(false);
  });

  it("o status é POR NÓ: tarefa de outro nó do mesmo fluxo não responde por esta", () => {
    expect(evaluateCondition(regra("sim"), fatos({ outro: "done" }), AGORA)).toBe(false);
    expect(evaluateCondition(regra("nao", "nao-existe"), fatos({ outro: "done" }), AGORA)).toBe(false);
  });

  it("o catálogo aceita a condição com nó e sim/não e recusa operador que não é igualdade", () => {
    const ok = { field: "task_status", op: "eq", value: "sim", key: NO };
    expect(conditionCheckSchema.safeParse(ok).success).toBe(true);
    expect(conditionCheckSchema.safeParse({ ...ok, op: "contains" }).success).toBe(false);
  });

  it("com ciclo, o mesmo nó criou duas tarefas: vale a mais RECENTE, qualquer que seja a ordem das linhas", () => {
    const antiga = { followup_node_id: NO, status: "done", created_at: "2026-11-20T10:00:00.000Z" };
    const nova = { followup_node_id: NO, status: "pending", created_at: "2026-11-27T10:00:00.000Z" };
    expect(statusDasTarefasPorNo([antiga, nova])).toEqual({ [NO]: "pending" });
    expect(statusDasTarefasPorNo([nova, antiga])).toEqual({ [NO]: "pending" });
    // A ligação desta volta ainda não aconteceu: a concluída da volta anterior não responde por ela.
    expect(evaluateCondition(regra("nao"), fatos(statusDasTarefasPorNo([nova, antiga])), AGORA)).toBe(true);
  });

  it("linha sem nó (vínculo perdido) não entra no mapa", () => {
    expect(statusDasTarefasPorNo([{ followup_node_id: null, status: "done", created_at: new Date(AGORA) }])).toEqual({});
  });
});

describe("o publish da regra de tarefa aponta para um nó «Lembrete interno» que EXISTE (#5401)", () => {
  const pos = { x: 0, y: 0 };
  function grafo(key: string, value = "nao"): FlowGraph {
    return {
      nodes: [
        { id: "t", type: "trigger", label: "t", position: pos, config: {} },
        {
          id: NO,
          type: "internal_task",
          label: "Ligar",
          position: pos,
          config: { titulo: "Ligar para o cliente", vence_em_dias: 1, atribuir_a: "dono_do_lead", prioridade: "medium" },
        },
        {
          id: "c",
          type: "condition",
          label: "c",
          position: pos,
          config: { combinator: "and", checks: [{ field: "task_status", op: "eq", value, key }] },
        },
        { id: "fim-sim", type: "end", label: "fim", position: pos, config: { outcome: "converted" } },
        { id: "fim-nao", type: "end", label: "fim", position: pos, config: { outcome: "exhausted" } },
      ],
      edges: [
        { id: "e1", source: "t", target: NO, priority: 0, condition: { type: "always" } },
        { id: "e2", source: NO, target: "c", priority: 0, condition: { type: "always" } },
        { id: "e3", source: "c", target: "fim-sim", priority: 0, condition: { type: "cond_result", value: true } },
        { id: "e4", source: "c", target: "fim-nao", priority: 1, condition: { type: "cond_result", value: false } },
      ],
    };
  }
  const errosDaRegra = (g: FlowGraph) => {
    const r = validateFlowForPublish(g);
    return r.ok ? [] : r.errors.filter((e) => e.node_id === "c").map((e) => e.message);
  };

  it("nó do grafo + «não» publica", () => {
    expect(errosDaRegra(grafo(NO))).toEqual([]);
  });

  it("sem nó escolhido, recusa dizendo o que escolher", () => {
    expect(errosDaRegra(grafo(""))).toEqual(["Regra 1: escolha qual tarefa do fluxo esta regra consulta."]);
  });

  it("nó que não está no grafo (apagado) recusa em vez de publicar uma regra sempre falsa", () => {
    expect(errosDaRegra(grafo("apagado"))).toHaveLength(1);
    expect(errosDaRegra(grafo("apagado"))[0]).toMatch(/não é mais de um nó «Lembrete interno»/);
  });
});
