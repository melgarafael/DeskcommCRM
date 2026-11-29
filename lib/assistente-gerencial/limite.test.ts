import { expect, it, vi } from "vitest";
import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { limiteDeMensagens } from "./limite";
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({ checkRateLimit: vi.fn() }));

it("soma as três superfícies no teto da pessoa e preserva o limite mais baixo do editor", async () => {
  vi.mocked(checkRateLimit).mockResolvedValue({ allowed: true, count: 1, limit: 8, window_sec: 60 });
  for (const area of ["conversa", "fluxo", "automacao"] as const) await limiteDeMensagens("empresa", "pessoa", area);
  expect(vi.mocked(checkRateLimit).mock.calls).toEqual([
    ["assistente:conversa:empresa:pessoa", 8, 60],
    ["assistente:fluxo:empresa:pessoa", 4, 60], ["assistente:conversa:empresa:pessoa", 8, 60],
    ["assistente:automacao:empresa:pessoa", 4, 60], ["assistente:conversa:empresa:pessoa", 8, 60],
  ]);
});
