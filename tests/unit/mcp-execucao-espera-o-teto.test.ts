import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** O teto por minuto para a execução de um trabalhador: a chamada espera a vez, em vez de ser recusada. */
let contador: Record<string, number> = {};
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({
  checkRateLimit: async (bucket: string, limit: number, windowSec: number) => {
    const chave = `${bucket}:${Math.floor(Date.now() / (windowSec * 1000))}`;
    contador[chave] = (contador[chave] ?? 0) + 1;
    return { allowed: contador[chave] <= limit, count: contador[chave], limit, window_sec: windowSec };
  },
}));
import type { McpAuthResult } from "@/lib/mcp/auth";
import { ESPERANDO_POR_EXECUCAO, esperarTetoMcp, verificarTetoMcp } from "@/lib/mcp/rate-limit";

const auth = { organizationId: "org-A", apiTokenId: "tok-1" } as McpAuthResult;
const aindaVale = vi.fn(async (): Promise<unknown> => undefined);
const chamar = (execucao = "exec-1") => {
  const r = { fim: "" };
  void esperarTetoMcp(auth, "read", execucao, aindaVale).then(() => (r.fim = "passou"), (e: Error) => (r.fim = e.message));
  return r;
};
const noSegundo = (s: number) => vi.setSystemTime(new Date(Date.UTC(2030, 0, 1, 12, 0, s)));
const encher = async (n = 60) => {
  for (let i = 0; i < n; i += 1) await verificarTetoMcp(auth, "read");
};

beforeEach(() => {
  vi.useFakeTimers();
  contador = {};
  aindaVale.mockReset().mockResolvedValue(undefined);
});
afterEach(() => vi.useRealTimers());

describe("a execução espera a vez", () => {
  it("dentro do teto passa na hora, sem conferir nada", async () => {
    noSegundo(30);
    const r = chamar();
    await vi.advanceTimersByTimeAsync(0);
    expect([r.fim, aindaVale.mock.calls.length]).toEqual(["passou", 0]);
  });

  it("a chamada 61 passa quando o minuto vira, e o token comum segue recusado na hora", async () => {
    noSegundo(30);
    await encher();
    await expect(verificarTetoMcp(auth, "read")).rejects.toMatchObject({ httpStatus: 429 });
    const r = chamar();
    await vi.advanceTimersByTimeAsync(29_000);
    expect(r.fim).toBe("");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(r.fim).toBe("passou");
  });

  it("responde antes de o programa desistir, e a repetição entra", async () => {
    noSegundo(2);
    await encher();
    const r = chamar();
    await vi.advanceTimersByTimeAsync(44_900);
    expect(r.fim).toBe("");
    await vi.advanceTimersByTimeAsync(100);
    expect(r.fim).toMatch(/^limite_por_minuto: .*Repita esta mesma chamada/);
    const outra = chamar();
    await vi.advanceTimersByTimeAsync(13_000);
    expect(outra.fim).toBe("passou");
  });

  it("para de esperar quando a execução deixa de valer", async () => {
    noSegundo(10);
    await encher();
    const r = chamar();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(r.fim).toBe("");
    aindaVale.mockRejectedValue(new Error("prazo_esgotado"));
    await vi.advanceTimersByTimeAsync(3_000);
    expect(r.fim).toBe("prazo_esgotado");
  });

  it("só um tanto espera por execução, e a vaga volta depois", async () => {
    noSegundo(30);
    await encher();
    const esperam = Array.from({ length: ESPERANDO_POR_EXECUCAO }, () => chamar());
    const [demais, deOutra] = [chamar(), chamar("exec-2")];
    await vi.advanceTimersByTimeAsync(0);
    expect(demais.fim).toMatch(/^limite_por_minuto: Há chamadas demais/);
    expect(deOutra.fim).toBe("");
    await vi.advanceTimersByTimeAsync(30_000);
    expect([...esperam, deOutra].map((r) => r.fim)).toEqual(Array(ESPERANDO_POR_EXECUCAO + 1).fill("passou"));
    await encher(60 - ESPERANDO_POR_EXECUCAO - 1);
    const nova = chamar();
    await vi.advanceTimersByTimeAsync(0);
    expect(nova.fim).toBe("");
  });
});
