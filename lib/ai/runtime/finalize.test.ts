import { expect, it, vi } from "vitest";

const update = vi.hoisted(() => vi.fn());
vi.mock("@/app/api/v1/messages/_handler", () => ({ sendMessageHandler: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => {
    const cadeia = { eq: () => cadeia, then: (ok: (r: unknown) => unknown) => Promise.resolve({ error: null }).then(ok) };
    return {
      from: () => ({ update: (linha: unknown) => (update(linha), cadeia) }),
      rpc: async () => ({ data: null, error: null }),
    };
  },
}));

import { finalizeRun } from "./finalize";

it("a execução que falhou guarda o motivo com a redação do motor, em até 500 caracteres", async () => {
  const base = { runId: "run-1", organizationId: "org-1", status: "failed" as const };
  await finalizeRun({ ...base, errorMessage: `Incorrect API key provided: sk-${"a1".repeat(12)}` });
  await finalizeRun({ ...base, errorMessage: "e".repeat(900) });

  expect(update.mock.calls[0]![0]).toMatchObject({ error_message: "Incorrect API key provided: [CHAVE]" });
  expect(update.mock.calls[1]![0].error_message).toHaveLength(500);
});
