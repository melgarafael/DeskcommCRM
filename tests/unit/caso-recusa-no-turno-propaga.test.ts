import { expect, it, vi } from "vitest";
import type { Pool } from "pg";
import { StaleServiceBoundaryError } from "@/lib/atendimento/fronteira";

// #5336: a recusa da fronteira no meio do turno tem de chegar a
// `disporJobAposFalha` (aviso na Central + nota no caso + cancelamento com o
// lease original). Um catch no handler a engolia e o job saía "concluído".
vi.mock("@/lib/agent-engine/agent/inbound-turn", async (orig) => ({
  ...(await orig<object>()),
  runAgentTurn: async () => { throw new StaleServiceBoundaryError(); },
}));
import { createCaseReplyTurnHandler } from "@/lib/agent-engine/agent/case-reply-turn";

it("recusa da fronteira no meio do case_reply_turn propaga até disporJobAposFalha (#5336)", async () => {
  const pool = { query: async (sql: string) =>
    sql.includes("from agent_cases ac")
      ? { rows: [{ status: "resolved", conversation_id: "c", channel_session_id: "s" }] }
      : { rows: [], rowCount: 1 } } as unknown as Pool;
  const handler = createCaseReplyTurnHandler({ log: { info() {}, warn() {}, error() {} } } as never);
  const job = { id: "j", organization_id: "o", contact_id: "k", kind: "case_reply_turn",
    payload: { case_id: "44444444-4444-4444-8444-444444444444", action: "resolved", body: "x" } } as never;
  await expect(handler(job, pool, { workerId: "w" })).rejects.toBeInstanceOf(StaleServiceBoundaryError);
});
