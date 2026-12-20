import { beforeEach, expect, it, vi } from "vitest";
import type pg from "pg";
const m = vi.hoisted(() => ({ load: vi.fn(), preview: vi.fn() }));
vi.mock("./agent-config", () => ({ loadAgentVersionConfig: m.load }));
vi.mock("./inbound-turn", () => ({ runAgentPreview: m.preview }));
import { testAgentVersion } from "./sandbox";
import type { InboundTurnDeps } from "./inbound-turn";
const config = () => ({
  toolIds: [],
  historyMessageWindow: 20,
  historyTokenWindow: 8000,
});
const input = {
  organizationId: "org",
  agentId: "agente",
  versionId: "versao",
  runId: "run",
  sampleMessage: "Qual o prazo?",
  channelId: null,
};
const pool = {} as pg.Pool;
const deps = {} as InboundTurnDeps;
beforeEach(() => {
  vi.resetAllMocks();
  m.load.mockResolvedValue(config());
});
it("telefone de amostra não cria identidade de contato", async () => {
  await testAgentVersion(pool, deps, { ...input, sampleContact: { phone: "+5511999990000" } });
  expect(m.preview).toHaveBeenCalledWith(deps, pool, expect.objectContaining({ contactId: null }));
});
it("contato resolvido pelo servidor prevalece sobre a amostra", async () => {
  await testAgentVersion(pool, deps, {
    ...input,
    authorizedContact: { id: "contato-real", name: "Teste", phone_number: "+5511999990000" },
    sampleContact: { phone: "outro" },
  });
  const p = m.preview.mock.calls[0]![2];
  expect(p.contactId).toBe("contato-real");
  expect(p.context.context.lead_id).toBe("contato-real");
  expect(p.context.context.contact.phone).toBe("+5511999990000");
});
