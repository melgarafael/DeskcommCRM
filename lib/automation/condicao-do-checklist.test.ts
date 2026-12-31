import { describe, expect, it } from "vitest";

import {
  CAMPO_DO_CHECKLIST_CONCLUIDO,
  conditionSchema,
  evaluateConditions,
  usaFatosDoChecklist,
} from "./conditions";
import { carregarFatosDoChecklist } from "./fatos-do-checklist";
import type { Db } from "@/lib/db";

/**
 * #4717 item 5 — a condição de automação "checklist concluído".
 *
 * Três provas, na ordem em que o motor vive:
 *
 *   1. a LEITURA (uma por avaliação) resume o checklist pela régua do painel;
 *   2. o AVALIADOR responde sim/não sem consultar o banco, e "não medido" é
 *      falso nos dois sentidos;
 *   3. a PORTA recusa valor que não seja sim/não.
 */

const ORG = "47170000-0000-4000-8000-000000000001";
const LEAD = "47170000-0000-4000-8000-000000000002";
const T1 = "47170000-0000-4000-8000-000000000011";
const T2 = "47170000-0000-4000-8000-000000000012";

/** Um banco de mentira com o mínimo que `lerChecklistDoNegocio` consulta. */
class BancoDoChecklist implements Db {
  constructor(
    private readonly situacoes: Record<string, string>,
    private readonly falhar = false,
    private readonly comPlano = true,
  ) {}

  async query<T>(sql: string, parametros?: unknown[]): Promise<T[]> {
    if (this.falhar) throw new Error("banco fora");
    const p = (parametros ?? []) as unknown[];

    if (sql.includes("insert into crm_lead_activities")) return [];

    if (sql.includes("from crm_lead_activities") && sql.includes("payload")) {
      if (!this.comPlano) return [];
      return [{ lead_id: LEAD, payload: { tarefa_ids: [T1, T2] }, created_at: "2026-12-01" }] as T[];
    }
    if (sql.includes("from crm_lead_activities") && sql.includes("performed_by_user_id")) {
      return [];
    }
    if (sql.includes("from crm_lead_activities")) return [];

    if (sql.includes("from crm_tasks")) {
      const ids = (p[2] as string[]) ?? [];
      return ids
        .filter((id) => id in this.situacoes)
        .map((id) => ({
          id,
          title: `Etapa ${id}`,
          status: this.situacoes[id],
          due_date: null,
        })) as T[];
    }
    if (sql.includes("fn_nomes_dos_membros")) return [];

    throw new Error(`SQL não esperado no dublê: ${sql.slice(0, 60)}`);
  }

  async queryOne<T>(sql: string, parametros?: unknown[]): Promise<T | null> {
    if (this.falhar) throw new Error("banco fora");
    const p = (parametros ?? []) as unknown[];
    if (sql.includes("from crm_leads")) {
      return (p[0] === LEAD ? { id: LEAD } : null) as T | null;
    }
    throw new Error(`SQL não esperado no dublê: ${sql.slice(0, 60)}`);
  }
}

function condicao(valor: "sim" | "nao") {
  return [{ field: CAMPO_DO_CHECKLIST_CONCLUIDO, op: "eq" as const, value: valor }];
}

describe("fatos do checklist (leitura uma vez por avaliação)", () => {
  it("resume o checklist pela régua do painel", async () => {
    const fatos = await carregarFatosDoChecklist(new BancoDoChecklist({ [T1]: "done", [T2]: "pending" }), {
      organizationId: ORG,
      leadId: LEAD,
    });
    expect(fatos.checklist).toEqual({ concluidos: 1, total: 2 });
  });

  it("card sem plano aplicado é 'não medido', não 'zero de zero'", async () => {
    const fatos = await carregarFatosDoChecklist(new BancoDoChecklist({}, false, false), {
      organizationId: ORG,
      leadId: LEAD,
    });
    expect(fatos.checklist).toBeNull();
  });

  it("falha de leitura é 'não medido' e não derruba a avaliação", async () => {
    const fatos = await carregarFatosDoChecklist(new BancoDoChecklist({}, true), {
      organizationId: ORG,
      leadId: LEAD,
    });
    expect(fatos.checklist).toBeNull();
  });
});

describe("avaliador da condição do checklist", () => {
  const fatos = (concluidos: number, total: number) => ({
    agora: "2026-12-07T12:00:00.000Z",
    checklist: { concluidos, total },
  });

  it("'sim' só responde verdadeiro quando TODOS os itens estão concluídos", () => {
    expect(evaluateConditions(condicao("sim"), {}, null, fatos(1, 2))).toBe(false);
    expect(evaluateConditions(condicao("sim"), {}, null, fatos(2, 2))).toBe(true);
    expect(evaluateConditions(condicao("nao"), {}, null, fatos(1, 2))).toBe(true);
    expect(evaluateConditions(condicao("nao"), {}, null, fatos(2, 2))).toBe(false);
  });

  it("sem fato lido, as DUAS respostas são falsas (não medido não decide)", () => {
    expect(evaluateConditions(condicao("sim"), {}, null, null)).toBe(false);
    expect(evaluateConditions(condicao("nao"), {}, null, null)).toBe(false);
  });

  it("card sem checklist nenhum também é falso nos dois sentidos", () => {
    const semChecklist = { agora: "2026-12-07T12:00:00.000Z", checklist: null };
    expect(evaluateConditions(condicao("sim"), {}, null, semChecklist)).toBe(false);
    expect(evaluateConditions(condicao("nao"), {}, null, semChecklist)).toBe(false);
  });

  it("as outras condições continuam decidindo pelo contexto (sem regressão)", () => {
    expect(
      evaluateConditions([{ field: "lead.status", op: "eq", value: "won" }], { lead: { status: "won" } }),
    ).toBe(true);
  });
});

describe("porta da condição do checklist", () => {
  it("aceita sim/não com 'igual a'", () => {
    expect(conditionSchema.safeParse({ field: CAMPO_DO_CHECKLIST_CONCLUIDO, op: "eq", value: "sim" }).success).toBe(
      true,
    );
    expect(conditionSchema.safeParse({ field: CAMPO_DO_CHECKLIST_CONCLUIDO, op: "eq", value: "nao" }).success).toBe(
      true,
    );
  });

  it("recusa valor fora de sim/não e operador que não seja 'igual a'", () => {
    const invalido = conditionSchema.safeParse({
      field: CAMPO_DO_CHECKLIST_CONCLUIDO,
      op: "eq",
      value: "3 de 7",
    });
    expect(invalido.success).toBe(false);

    const operador = conditionSchema.safeParse({
      field: CAMPO_DO_CHECKLIST_CONCLUIDO,
      op: "contains",
      value: "sim",
    });
    expect(operador.success).toBe(false);
  });

  it("reconhece a condição dentro de grupo (o motor lê o fato uma vez)", () => {
    expect(usaFatosDoChecklist(condicao("sim"))).toBe(true);
    expect(usaFatosDoChecklist({ all: condicao("nao") })).toBe(true);
    expect(usaFatosDoChecklist([{ field: "lead.status", op: "eq", value: "won" }])).toBe(false);
  });
});