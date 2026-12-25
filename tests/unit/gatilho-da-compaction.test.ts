/**
 * #6845: o editor do agente lê o gatilho da compaction do mesmo `.env` do motor.
 */
import { describe, expect, it } from "vitest";

import { gatilhoDaCompaction } from "@/lib/ai/agents/gatilho-da-compaction";

const ENV_MINIMA = {
  NODE_ENV: "test",
  SUPABASE_DB_URL: "postgresql://postgres:postgres@localhost/postgres",
  NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:1",
  SUPABASE_SERVICE_ROLE_KEY: "test-key",
} as const;

describe("gatilhoDaCompaction", () => {
  it("sem a variável, é o padrão do motor (40)", () => {
    expect(gatilhoDaCompaction({ ...ENV_MINIMA })).toBe(40);
  });

  it("com a variável, é o valor dela", () => {
    expect(gatilhoDaCompaction({ ...ENV_MINIMA, COMPACTION_TRIGGER_MESSAGES: "25" })).toBe(25);
  });

  it("com o .env inválido, a tela segue sem o aviso em vez de cair", () => {
    expect(gatilhoDaCompaction({ ...ENV_MINIMA, COMPACTION_TRIGGER_MESSAGES: "muitas" })).toBeUndefined();
  });
});
