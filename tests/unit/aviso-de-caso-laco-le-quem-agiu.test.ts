// @vitest-environment node
/**
 * O laço de retorno mede quanto a equipe demora a agir num caso. Quem agiu vem de
 * `agent_case_events.actor_kind`, e a pessoa da equipe é gravada como `human`
 * (CHECK da tabela: agent | human | system | lead). O banco falso aplica os
 * filtros de igualdade: vocabulário errado aqui dá sempre zero ação.
 */
import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

import { lerEstadoDaTelaDeAviso } from "@/lib/escalacao/tela-do-aviso";

const ORG = "00000000-0000-4000-8000-000000000001";
const AGORA = new Date("2026-12-24T12:00:00.000Z");

const TABELAS: Record<string, Array<Record<string, unknown>>> = {
  agent_cases: [{ id: "caso", organization_id: ORG, opened_at: "2026-12-20T12:00:00.000Z" }],
  agent_case_events: [
    { case_id: "caso", organization_id: ORG, actor_kind: "agent", created_at: "2026-12-20T12:00:01.000Z" },
    { case_id: "caso", organization_id: ORG, actor_kind: "human", created_at: "2026-12-20T12:30:00.000Z" },
  ],
};

function banco(): SupabaseClient {
  const from = (tabela: string) => {
    const filtros: Array<(l: Record<string, unknown>) => boolean> = [];
    const linhas = () => (TABELAS[tabela] ?? []).filter((l) => filtros.every((f) => f(l)));
    const q: Record<string | symbol, unknown> = new Proxy(
      {},
      {
        get: (_alvo, nome) => {
          if (nome === "eq") return (c: string, v: unknown) => (filtros.push((l) => l[c] === v), q);
          if (nome === "maybeSingle") return async () => ({ data: linhas()[0] ?? null, error: null });
          if (nome === "then") {
            return (ok: (r: unknown) => unknown) =>
              Promise.resolve({ data: linhas(), error: null, count: linhas().length }).then(ok);
          }
          return () => q;
        },
      },
    );
    return q;
  };
  return { from, rpc: async () => ({ data: null, error: null }) } as unknown as SupabaseClient;
}

describe("laço de retorno do aviso de caso", () => {
  it("conta a ação da pessoa da equipe, e o tempo até ela", async () => {
    const estado = await lerEstadoDaTelaDeAviso({
      db: banco(),
      admin: banco(),
      organizationId: ORG,
      urlPublica: "https://exemplo.test",
      agora: AGORA,
    });
    expect(estado.laco.semAviso).toMatchObject({ casos: 1, respondidos: 1, medianaMinutos: 30 });
  });
});
