import { beforeEach, expect, it, vi } from "vitest";
import type { ContextoPlano } from "./preparar-plano";
import { consultarGestao } from "./gestao-da-empresa";
const mock = vi.hoisted(() => ({
  limite: vi.fn(),
  ler: vi.fn(),
  acesso: vi.fn(),
  buscar: vi.fn(),
}));
vi.mock("@/lib/metrics/funil-da-organizacao", () => ({
  carregarFunilDaOrganizacao: mock.ler,
  JANELA_PADRAO_DO_FUNIL_MS: 30 * 86400000,
}));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({ checkRateLimit: mock.limite }));
vi.mock("@/lib/mcp/tools/relatorios", () => ({ TETO_DO_RELATORIO_POR_MINUTO: 10 }));
vi.mock("./preparar-plano", () => ({
  acesso: mock.acesso,
  Impedimento: class extends Error {},
  buscarFunilAtivo: mock.buscar,
}));
const q = {
  select: () => q,
  eq: () => q,
  single: () => q,
  throwOnError: async () => ({ data: { timezone: "America/Sao_Paulo" } }),
};
const c = { org: "empresa", db: { from: () => q } } as unknown as ContextoPlano;
const telas = ["/app/metrics", "/app/kanban"];
const pedido = { area: "conversao" as const, funil: "Loja", de: null, ate: null };
beforeEach(() => {
  vi.resetAllMocks();
  mock.limite.mockResolvedValue({ allowed: true });
  mock.buscar.mockResolvedValue({ id: "loja", name: "Loja" });
});
it("exige ambas as telas e limita leituras por empresa antes de calcular", async () => {
  for (const t of telas) await expect(consultarGestao(c, pedido, [t])).rejects.toThrow(/permissão/);
  expect(mock.limite).not.toHaveBeenCalled();
  await expect(consultarGestao(c, { ...pedido, ate: "2026-05-12" }, telas)).rejects.toThrow(
    /período/,
  );
  mock.limite.mockResolvedValue({ allowed: false });
  await expect(consultarGestao(c, pedido, telas)).rejects.toThrow(/minuto/);
  expect(mock.limite).toHaveBeenCalledWith("mcp:tool:crm_get_funnel_report:empresa", 10, 60);
  expect(mock.ler).not.toHaveBeenCalled();
});
it.each([
  [0, 0, false, null],
  [4, 1, false, 0.25],
  [4, 1, true, null],
] as const)(
  "não inventa conversão com %i criados, %i ganhos e corte %s",
  async (criados, ganhos, truncado, taxa) => {
    mock.ler.mockResolvedValue({
      ok: true,
      criadosNaJanela: { criados, ganhos, truncado },
      relatorio: {
        truncado,
        conversao: {
          etapas: [{ etapa: { id: "interno", nome: "Novo" }, entraram: 1, passaram: 0, taxa: 0 }],
        },
      },
    });
    const r = await consultarGestao(c, pedido, telas);
    expect(mock.ler).toHaveBeenCalledWith(
      c.db,
      expect.objectContaining({ organizationId: c.org, pipelineId: "loja" }),
    );
    expect(r).toMatchObject({
      criados: truncado ? null : criados,
      ganhos: truncado ? null : ganhos,
      taxa,
      parcial: truncado,
      etapas: truncado ? [] : [expect.objectContaining({ etapa: "Novo" })],
    });
    expect(JSON.stringify(r)).not.toContain("interno");
  },
);
