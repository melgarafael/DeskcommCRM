import { describe, expect, it } from "vitest";

import { conditionCheckSchema } from "./graph-schema";
import { evaluateCondition, type LeadFacts } from "./node-handlers";

/**
 * #5345 — «a tarefa criada por este fluxo foi concluída?».
 *
 * O nó `internal_task` cria a tarefa de ligar e o fluxo não tinha como saber se
 * ela foi feita: a mensagem do dia 6 saía mesmo para quem já tinha sido
 * atendido por telefone. A condição responde SIM/NÃO sobre a tarefa que ESTE
 * fluxo criou, pelo vínculo `<enrollment_id>:<node_id>` gravado em
 * `crm_tasks.source_ref`.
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
});
