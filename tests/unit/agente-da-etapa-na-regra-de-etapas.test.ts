/**
 * O agente da etapa (A15, migration 9645) é gravado e lido pela regra de etapas.
 *
 * Os modos de falha vigiados: gravar o id de um agente que não é desta
 * organização (ou está arquivado) e só descobrir no banco, com 23503 cru; não
 * conseguir TIRAR o agente de uma etapa; e a tela receber a etapa sem o campo.
 */
import { describe, expect, it, vi } from "vitest";

import { atualizarEtapa, corpo } from "@/lib/leads/stage-operations";

vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));

const ORG = "11111111-1111-1111-1111-111111111111";
const ETAPA = "33333333-3333-3333-3333-333333333333";
const PIPE = "44444444-4444-4444-4444-444444444444";
const AGENTE = "55555555-5555-5555-5555-555555555555";

const etapa = (over: Record<string, unknown> = {}) => ({
  id: ETAPA, name: "Curadoria", slug: "curadoria", position: 2,
  is_won: false, is_lost: false, is_archived: false, win_probability: null,
  agent_stage_hint: null, last_change_actor_kind: null, last_change_at: null, ...over,
});

function supabaseDeSessao(opcoes: { agenteExiste: boolean }, updates: Record<string, unknown>[], filtros: Array<[string, string, unknown]>) {
  return {
    from(tabela: string) {
      const q = {
        select: () => q,
        eq: (coluna: string, valor: unknown) => (filtros.push([tabela, coluna, valor]), q),
        is: (coluna: string, valor: unknown) => (filtros.push([tabela, coluna, valor]), q),
        order: async () => ({ data: [etapa()], error: null }),
        maybeSingle: async () => ({
          data: tabela === "crm_pipelines" ? { id: PIPE } : tabela === "ai_agents" && opcoes.agenteExiste ? { id: AGENTE } : null,
          error: null,
        }),
        update: (patch: Record<string, unknown>) => {
          updates.push(patch);
          const u = { eq: () => u, then: (ok: (v: unknown) => unknown) => Promise.resolve({ error: null }).then(ok) };
          return u;
        },
      };
      return q;
    },
  };
}

const deps = (supabase: unknown) => ({
  supabase: supabase as never,
  organizationId: ORG,
  actor: { type: "user", id: "u1", role: "manager" } as never,
  requestId: "r1",
});

describe("o agente da etapa é gravado pela regra de etapas", () => {
  it("PATCH com `agent_id` grava a coluna — e só ela, com a autoria", async () => {
    const updates: Record<string, unknown>[] = [];
    await atualizarEtapa(deps(supabaseDeSessao({ agenteExiste: true }, updates, [])), {
      pipelineId: PIPE, stageId: ETAPA, pedido: { agent_id: AGENTE },
    });
    expect(updates).toHaveLength(1);
    expect(Object.keys(updates[0]!).sort()).toEqual(["agent_id", "last_change_actor_kind", "last_change_at"]);
    expect(updates[0]).toMatchObject({ agent_id: AGENTE });
  });

  it("o agente é conferido na ORGANIZAÇÃO e entre os NÃO arquivados", async () => {
    const filtros: Array<[string, string, unknown]> = [];
    await atualizarEtapa(deps(supabaseDeSessao({ agenteExiste: true }, [], filtros)), {
      pipelineId: PIPE, stageId: ETAPA, pedido: { agent_id: AGENTE },
    });
    expect(filtros).toContainEqual(["ai_agents", "organization_id", ORG]);
    expect(filtros).toContainEqual(["ai_agents", "id", AGENTE]);
    expect(filtros).toContainEqual(["ai_agents", "archived_at", null]);
  });

  it("agente que não existe (de outra organização ou arquivado): 422 em português, nada é gravado", async () => {
    const updates: Record<string, unknown>[] = [];
    await expect(
      atualizarEtapa(deps(supabaseDeSessao({ agenteExiste: false }, updates, [])), {
        pipelineId: PIPE, stageId: ETAPA, pedido: { agent_id: AGENTE },
      }),
    ).rejects.toMatchObject({ status: 422 });
    expect(updates).toHaveLength(0);
  });

  it("`agent_id: null` TIRA o agente da etapa, sem consultar agente nenhum", async () => {
    const updates: Record<string, unknown>[] = [];
    const filtros: Array<[string, string, unknown]> = [];
    await atualizarEtapa(deps(supabaseDeSessao({ agenteExiste: false }, updates, filtros)), {
      pipelineId: PIPE, stageId: ETAPA, pedido: { agent_id: null },
    });
    expect(updates[0]).toMatchObject({ agent_id: null });
    expect(filtros.some(([tabela]) => tabela === "ai_agents")).toBe(false);
  });

  it("a etapa sai para a tela com o agente; etapa anterior à coluna sai sem agente", () => {
    expect(corpo([etapa({ agent_id: AGENTE }) as never]).etapas[0]!.agent_id).toBe(AGENTE);
    expect(corpo([etapa() as never]).etapas[0]!.agent_id).toBeNull();
  });
});
