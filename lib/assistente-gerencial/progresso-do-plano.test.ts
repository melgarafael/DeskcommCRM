// @vitest-environment node
import { randomUUID } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";
import { query, queryOne } from "@/lib/db";
import { avancar, revisarPendentes } from "./executar-plano";
import { assinarPlano } from "./assinatura-do-plano";
import { avancarPersistido, cancelarPlano, retomarPlano } from "./progresso-do-plano";
import type { ContextoPlano } from "./preparar-plano";
import type { Passo } from "./plano";

vi.mock("@/lib/env", () => ({ env: { AI_CRED_AES_KEY: Buffer.alloc(32, 8).toString("base64") } }));
vi.mock("@/lib/db", () => ({ query: vi.fn(), queryOne: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("./executar-plano", () => ({
  avancar: vi.fn(),
  revisarPendentes: vi.fn(),
  incerto: "Este passo pode ter sido gravado. Confira os registros antes de fazer outro pedido.",
}));

const c = {
  org: randomUUID(),
  usuario: randomUUID(),
  requestId: randomUUID(),
  db: {},
} as ContextoPlano;
const passo = (): Passo => ({
  tipo: "tarefa",
  contato: { id: randomUUID(), nome: "Lia", versao: new Date().toISOString() },
  negocio: null,
  titulo: "Ligar",
  prazo: new Date(Date.now() + 86400000).toISOString(),
});
const plano = () =>
  assinarPlano({
    id: randomUUID(),
    org: c.org,
    usuario: c.usuario,
    vence: new Date(Date.now() + 600000).toISOString(),
    fuso: "UTC",
    publico: null,
    passos: [passo(), passo()],
    conferidos: [],
  });
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(revisarPendentes).mockImplementation(async (_c, d) => d.passos);
});
it("um segundo clique não alcança a operação nativa quando outra aba já reservou o passo", async () => {
  const p = plano();
  vi.mocked(queryOne)
    .mockResolvedValueOnce({ plan: p, state: "ready" })
    .mockResolvedValueOnce(null);
  await expect(avancarPersistido(c, p, true, "http://localhost")).rejects.toThrow("pendente");
  expect(avancar).not.toHaveBeenCalled();
});
it("consulta o recibo de uma resposta perdida sem executar o passo seguinte", async () => {
  const p = plano(),
    seguinte = assinarPlano({
      ...p.dados,
      conferidos: [{ id: randomUUID(), versao: new Date().toISOString() }],
    });
  vi.mocked(queryOne).mockResolvedValueOnce({ plan: seguinte, state: "ready" });
  expect(await avancarPersistido(c, p, false, "http://localhost")).toEqual(seguinte);
  expect(avancar).not.toHaveBeenCalled();
});
it("um passo incerto aceita somente conferência, inclusive depois de uma queda", async () => {
  const p = plano(),
    seguinte = assinarPlano({
      ...p.dados,
      conferidos: [{ id: randomUUID(), versao: new Date().toISOString() }],
    });
  vi.mocked(queryOne)
    .mockResolvedValueOnce({ plan: p, state: "checking" })
    .mockResolvedValueOnce({ plan: p, state: "checking" })
    .mockResolvedValueOnce({ state: "ready" });
  await expect(avancarPersistido(c, p, true, "http://localhost")).rejects.toThrow("pendente");
  vi.mocked(avancar).mockResolvedValue(seguinte);
  expect(await avancarPersistido(c, p, false, "http://localhost")).toEqual(seguinte);
  expect(avancar).toHaveBeenCalledExactlyOnceWith(c, p.dados, false, "http://localhost");
});
it("avisa quando a confirmação chega depois que outra aba encerrou a revisão", async () => {
  const p = plano();
  vi.mocked(queryOne)
    .mockResolvedValueOnce({ plan: p, state: "checking" })
    .mockResolvedValueOnce({ state: "cancelled" });
  vi.mocked(avancar).mockResolvedValueOnce(
    assinarPlano({
      ...p.dados,
      conferidos: [{ id: randomUUID(), versao: new Date().toISOString() }],
    }),
  );
  await expect(avancarPersistido(c, p, false, "http://localhost")).rejects.toThrow(
    /pode ter sido gravado.*Confira os registros/,
  );
  expect(avancar).toHaveBeenCalledExactlyOnceWith(c, p.dados, false, "http://localhost");
});
it("cancelar invalida o restante inclusive para uma aba com a assinatura anterior", async () => {
  const p = plano();
  vi.mocked(queryOne)
    .mockResolvedValueOnce({ plan_id: p.dados.id })
    .mockResolvedValueOnce({ plan: p, state: "cancelled" });
  await cancelarPlano(c, p.dados.id, p);
  expect(query).not.toHaveBeenCalled();
  expect(queryOne).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("'cancelled'"), [
    c.org,
    c.usuario,
    p.dados.id,
  ]);
  await expect(avancarPersistido(c, p, true, "http://localhost")).rejects.toThrow(
    "não está disponível",
  );
  expect(avancar).not.toHaveBeenCalled();
});
it("uma permissão revogada impede recuperar detalhes e renovar o prazo", async () => {
  const p = plano();
  vi.mocked(queryOne).mockResolvedValueOnce({ plan: p, state: "ready" });
  vi.mocked(revisarPendentes).mockRejectedValueOnce(Error("Sem permissão"));
  await expect(retomarPlano(c, p.dados.id)).rejects.toThrow("Sem permissão");
  expect(queryOne).toHaveBeenCalledTimes(1);
});
it("um plano alheio nunca pode iniciar ou receber um recibo", async () => {
  const p = plano();
  await expect(
    avancarPersistido({ ...c, org: randomUUID() }, p, true, "http://localhost"),
  ).rejects.toThrow();
  await expect(
    avancarPersistido({ ...c, usuario: randomUUID() }, p, true, "http://localhost"),
  ).rejects.toThrow();
  expect(query).not.toHaveBeenCalled();
});
it("renova uma revisão expirada até o teto original, sem autorizar escrita", async () => {
  const p = plano();
  const anterior = assinarPlano({ ...p.dados, vence: new Date(Date.now() - 10000).toISOString() });
  const teto = new Date(Date.now() + 90000);
  vi.mocked(queryOne)
    .mockResolvedValueOnce({ plan: anterior, state: "checking", expires_at: teto })
    .mockResolvedValueOnce({ plan_id: p.dados.id });
  const volta = await retomarPlano(c, p.dados.id);
  expect(volta.plano.dados.vence).toBe(teto.toISOString());
  expect(volta.incerto).toBe(true);
  expect(volta.plano.assinatura).not.toBe(anterior.assinatura);
  expect(avancar).not.toHaveBeenCalled();
});
it("não recupera resultado alterado nem registro que expirou ou saiu do escopo", async () => {
  const p = plano();
  p.dados.fuso = "UTC+1";
  vi.mocked(queryOne)
    .mockResolvedValueOnce({ plan: p, state: "ready" })
    .mockResolvedValueOnce(null);
  await expect(retomarPlano(c, p.dados.id)).rejects.toThrow("não está disponível");
  await expect(retomarPlano(c, p.dados.id)).rejects.toThrow("não está disponível");
  expect(revisarPendentes).not.toHaveBeenCalled();
  expect(query).not.toHaveBeenCalled();
});
it("não deixa uma revisão pendente ao recusar o primeiro passo", async () => {
  vi.mocked(revisarPendentes).mockRejectedValueOnce(Error("mudou"));
  await expect(avancarPersistido(c, plano(), true, "http://localhost")).rejects.toThrow("mudou");
  expect(query).not.toHaveBeenCalled();
  expect(avancar).not.toHaveBeenCalled();
});
