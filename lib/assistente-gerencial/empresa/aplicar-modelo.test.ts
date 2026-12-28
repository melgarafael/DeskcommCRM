import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { lePlanosDoSettings } from "@/lib/tarefas/plano";
import { tarefasParaRevisao, verificarTarefas } from "./aplicar-modelo";
import { pedidoDeAplicacao, type Aplicacao } from "./aplicar-modelo-schema";

const modelo = lePlanosDoSettings({
  task_plans: [
    {
      id: randomUUID(),
      nome: "Visita",
      passos: ["Ligar", "Retornar"].map((titulo, i) => ({
        titulo,
        prioridade: "medium",
        vence_em_dias: i,
        atribuir_a: "dono_do_lead",
      })),
    },
  ],
})[0]!;
const p: Aplicacao = {
  tipo: "aplicar_modelo",
  id: randomUUID(),
  instante: "2026-01-01T00:00:00.000Z",
  base: "a".repeat(64),
  modelo: modelo.id,
  nome: modelo.nome,
  negocio: randomUUID(),
  titulo: "Reforma",
  contatoId: randomUUID(),
  pessoa: "Andreia",
  dono: randomUUID(),
  vendedor: "Lucas",
  versao: "1",
  tarefas: tarefasParaRevisao(modelo),
};
const linhas = p.tarefas.map((t, i) => ({
  id: randomUUID(),
  title: t.titulo,
  description: null,
  priority: t.prioridade,
  status: "pending",
  assigned_to: p.dono,
  contact_id: p.contatoId,
  due_date: new Date(Date.parse(p.instante) + i * 86400000),
  plan_step: i + 1,
}));
const ids = linhas.map((l) => l.id);
describe("Aplicação de um modelo ao negócio", () => {
  it("confere o mesmo instante em Date e ISO e recusa uma aplicação anterior à revisão", () => {
    const iso = linhas.map((x) => ({ ...x, due_date: x.due_date.toISOString() }));
    expect(verificarTarefas(p, ids, iso)).toBe(verificarTarefas(p, ids, linhas));
    const posterior = { ...p, instante: new Date(linhas[0]!.due_date.getTime() + 1).toISOString() };
    expect(() => verificarTarefas(posterior, ids, linhas)).toThrow();
    expect(() => verificarTarefas(posterior, ids, iso)).toThrow();
  });
  it("não aceita ids nem campos extras do modelo de linguagem", () => {
    const a = { modelo: "Visita", negocio: "Reforma", pessoa: null };
    expect(
      pedidoDeAplicacao.safeParse({ aplicacoes: [a, { ...a, negocio: "Obra" }] }).success,
    ).toBe(true);
    expect(pedidoDeAplicacao.safeParse({ aplicacoes: [{ ...a, usuario: p.dono }] }).success).toBe(
      false,
    );
    expect(pedidoDeAplicacao.safeParse({ aplicacoes: Array(13).fill(a) }).success).toBe(false);
  });
  it("recusa prazos, responsáveis e interpolações fora da revisão", () => {
    const passo = modelo.passos[0]!;
    for (const s of [
      { ...passo, titulo: "{{lead.title}}" },
      { ...passo, atribuir_a: { usuario_id: p.dono } },
      { ...passo, prazo: { modo: "campo_de_data" as const, campo: "visita", dias: 0 } },
    ]) {
      expect(() => tarefasParaRevisao({ ...modelo, passos: [s] })).toThrow();
    }
  });
  it("confere ids, pessoa, ordem, contato, descrição e prazo de cada tarefa", () => {
    expect(verificarTarefas(p, ids, linhas, Date.parse(p.instante))).toBe(
      verificarTarefas(p, ids, linhas),
    );
    for (const m of [
      { status: "done" },
      { assigned_to: randomUUID() },
      { contact_id: randomUUID() },
      { due_date: p.instante },
      { priority: "high" },
      { title: "Outra" },
      { description: "Outra" },
      { id: ids[0]! },
      { plan_step: 1 },
    ]) {
      expect(() => verificarTarefas(p, ids, [linhas[0]!, { ...linhas[1]!, ...m }])).toThrow();
    }
    expect(() => verificarTarefas(p, ids, linhas.slice(1))).toThrow();
    expect(() => verificarTarefas(p, [...ids].reverse(), linhas)).toThrow();
  });
});
