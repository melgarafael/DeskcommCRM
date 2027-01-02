import { beforeEach, describe, expect, it, vi } from "vitest";

const feito = vi.hoisted(() => ({
  propostas: vi.fn(async () => ({ aplicados: 2, resolvidos: 1 })),
  avaliacoes: vi.fn(async () => 4),
  ensaios: vi.fn(async () => 5),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/agent-engine/db/request-pool", () => ({ getRequestPool: () => "pool" }));
vi.mock("@/lib/trabalhadores/propostas/aplicar", () => ({ andarPropostas: feito.propostas }));
vi.mock("@/lib/trabalhadores/avaliacao/medir", () => ({ andarAvaliacoes: feito.avaliacoes }));
vi.mock("@/lib/trabalhadores/ensaio/ensaio", () => ({ avancarEnsaios: feito.ensaios }));

import { EVENTOS_DE_ROTINA } from "@/lib/trabalhadores/contratos";
import { PASSOS, rodarRelogio } from "@/lib/trabalhadores/relogio";
import { DETECTORES } from "@/lib/trabalhadores/relogio-encaixes";

/** Banco sem rotinas: o que interessa é quem o relógio chama. */
const vazio = {
  rpc: vi.fn(async (nome: string) => ({ data: nome === "fn_trabalhadores_varrer" ? 1 : {}, error: null })),
  from: () => {
    const consulta: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => ok({ data: [], error: null }) };
    for (const metodo of ["select", "eq", "neq", "in", "order", "limit"]) consulta[metodo] = () => consulta;
    return consulta;
  },
};

describe("o relógio com tudo ligado", () => {
  beforeEach(() => vi.clearAllMocks());

  it("todo evento de rotina tem detector", () => {
    expect(Object.keys(DETECTORES).sort()).toEqual([...EVENTOS_DE_ROTINA].sort());
  });

  it("libera a vaga primeiro e roda propostas, avaliações e ensaios", async () => {
    expect(PASSOS.slice(0, 2).map((p) => p.nome)).toEqual(["silencio", "varrer"]);
    expect(await rodarRelogio(vazio as never, ["parada"], "req")).toEqual({
      feitos: { silencio: 0, varrer: 1, contas: 0, agendar: 0, detectar: 0, propostas: 3, avaliacoes: 4, ensaios: 5 },
      falharam: [],
    });
    expect(feito.propostas).toHaveBeenCalledWith(vazio, "pool", "req");
    expect(feito.avaliacoes).toHaveBeenCalledWith(vazio, ["parada"], "req");
    expect(feito.ensaios).toHaveBeenCalledWith(vazio, "pool", "req");
  });

  it.each(["propostas", "avaliacoes", "ensaios"] as const)("falha em %s não impede os outros e aparece", async (nome) => {
    feito[nome].mockRejectedValueOnce(new Error("fictício"));
    const r = await rodarRelogio(vazio as never, [], "req");
    expect(r.falharam).toEqual([nome]);
    expect(Object.keys(r.feitos)).toHaveLength(7);
  });
});
