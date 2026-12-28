// @vitest-environment node
import { randomUUID } from "node:crypto";
import { expect, it, vi, beforeEach } from "vitest";
import { consultarRevisoesDaConversa } from "./revisoes-da-conversa";
import type { ContextoPlano } from "./preparar-plano";
import { listarProgresso, retomarPlano } from "./progresso-do-plano";

vi.mock("./progresso-do-plano", () => ({ listarProgresso: vi.fn(), retomarPlano: vi.fn() }));
vi.mock("./preparar-plano", () => ({ Impedimento: class extends Error {} }));
const c = {
  org: randomUUID(),
  usuario: randomUUID(),
  requestId: randomUUID(),
  db: {},
} as ContextoPlano;
const item = {
  id: randomUUID(),
  inicio: new Date().toISOString(),
  salvos: 1,
  total: 4,
  incerto: true,
  encerrado: false,
  concluido: false,
};
beforeEach(() => vi.resetAllMocks());

it("só conta as revisões ao perguntar onde parou, sem expor identificadores ao modelo", async () => {
  vi.mocked(listarProgresso).mockResolvedValue([
    item,
    { ...item, id: randomUUID(), concluido: true },
    { ...item, id: randomUUID(), encerrado: true },
  ]);
  expect(await consultarRevisoesDaConversa(c, false)).toEqual({
    resumo: {
      revisoes_abertas: 1,
      revisoes_concluidas: 1,
      passos_conferidos: 1,
      total_de_passos: 4,
      pendente_de_conferencia: true,
    },
  });
  expect(retomarPlano).not.toHaveBeenCalled();
});

it("não escolhe um plano quando há dois pendentes ou todos foram encerrados", async () => {
  vi.mocked(listarProgresso)
    .mockResolvedValueOnce([item, { ...item, id: randomUUID() }])
    .mockResolvedValueOnce([{ ...item, encerrado: true }]);
  await expect(consultarRevisoesDaConversa(c, true)).rejects.toThrow(/escolha/);
  await expect(consultarRevisoesDaConversa(c, true)).rejects.toThrow(/Não há/);
  expect(retomarPlano).not.toHaveBeenCalled();
});

it("mostra as contagens relidas caso uma confirmação termine entre a listagem e a retomada", async () => {
  vi.mocked(listarProgresso).mockResolvedValue([item]);
  const recuperada = {
    plano: { dados: { conferidos: [{}, {}], passos: [{}, {}, {}, {}] } },
    incerto: false,
  };
  vi.mocked(retomarPlano).mockResolvedValue(recuperada as Awaited<ReturnType<typeof retomarPlano>>);
  const r = await consultarRevisoesDaConversa(c, true);
  expect(retomarPlano).toHaveBeenCalledWith(c, item.id);
  expect(r.recuperada).toBe(recuperada);
  expect(r.resumo).toMatchObject({ passos_conferidos: 2, pendente_de_conferencia: false });
});
