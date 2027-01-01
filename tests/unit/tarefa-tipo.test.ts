import { describe, expect, it, vi } from "vitest";

import { listarTarefasHandler } from "@/app/api/v1/tasks/_handler";

/** Cliente que só anota os `eq` pedidos e devolve lista vazia. */
function clienteQueAnota() {
  const eqs: [string, unknown][] = [];
  const consulta: Record<string, unknown> = {
    then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(ok),
  };
  for (const m of ["select", "order", "limit", "in", "is", "gte", "lte"]) consulta[m] = () => consulta;
  consulta.eq = (coluna: string, valor: unknown) => {
    eqs.push([coluna, valor]);
    return consulta;
  };
  return { eqs, supabase: { from: vi.fn(() => consulta) } };
}

const ctx = { organization_id: "org", actor: { type: "user" as const, id: "eu" }, requestId: "r" };

describe("filtro de tarefas por tipo", () => {
  it("recorta pelo tipo pedido", async () => {
    const { eqs, supabase } = clienteQueAnota();
    await listarTarefasHandler(supabase as never, ctx as never, { task_type: "visit" });
    expect(eqs).toContainEqual(["task_type", "visit"]);
  });

  it("sem filtro, não recorta por tipo (as tarefas sem tipo continuam na lista)", async () => {
    const { eqs, supabase } = clienteQueAnota();
    await listarTarefasHandler(supabase as never, ctx as never, {});
    expect(eqs.map(([coluna]) => coluna)).not.toContain("task_type");
  });
});
