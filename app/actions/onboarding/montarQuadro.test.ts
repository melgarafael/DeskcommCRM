// @vitest-environment node
import { expect, it, vi, beforeEach } from "vitest";
import { aplicarQuadro } from "./montarQuadro";
import { PACOTE_PADRAO } from "@/lib/onboarding/pacotes-de-funil";
const mocks = vi.hoisted(() => ({
  estado: vi.fn(),
  ler: vi.fn(),
  admin: vi.fn(),
  rpc: vi.fn(),
  audit: vi.fn(),
  registrar: vi.fn(),
}));
vi.mock("./_shared", () => ({
  requireOnboardingCtx: async () => ({ orgId: "empresa", userId: "pessoa" }),
  loadOnboardingState: mocks.estado,
  patchOnboardingState: mocks.registrar,
  OnboardingError: class extends Error {},
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mocks.admin }));
vi.mock("@/lib/onboarding/quadro-do-passo", () => ({ carregarQuadroAtual: mocks.ler }));
vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));
vi.mock("next/navigation", () => ({
  redirect: () => {
    throw Error("redirecionou");
  },
}));
const anterior = { pipelineId: "funil", nome: "Original", colunas: ["Entrada", "Venda"] };
const proposta = { ...PACOTE_PADRAO.proposta, nome: "Vendas revisadas" };
function preparar() {
  const fd = new FormData();
  fd.set("quadro", JSON.stringify(proposta));
  fd.set("quadro_da_aba", JSON.stringify(anterior));
  fd.set("organizacao_da_aba", "empresa");
  fd.set("usuario_da_aba", "pessoa");
  fd.set("origem", "ia");
  return fd;
}
beforeEach(() => {
  vi.resetAllMocks();
  mocks.estado.mockResolvedValue({ onboardedAt: null });
  mocks.ler.mockResolvedValue(anterior);
  const q = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    neq: vi.fn().mockResolvedValue({ data: [] }),
  };
  mocks.admin.mockReturnValue({ from: () => q, rpc: mocks.rpc });
  mocks.rpc.mockResolvedValue({ data: { ok: true } });
});
it.each(["organizacao_da_aba", "usuario_da_aba", "quadro_da_aba"])(
  "bloqueia troca ou ausência de %s antes de qualquer alteração",
  async (campo) => {
    const dados = preparar();
    dados.set(campo, "outro");
    expect(await aplicarQuadro(dados)).toMatchObject({ ok: false });
    dados.delete(campo);
    expect(await aplicarQuadro(dados)).toMatchObject({ ok: false });
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  },
);
it("recusa o passo concluído ou colunas alteradas em outra aba", async () => {
  mocks.estado.mockResolvedValueOnce({ onboardedAt: "2026-01-01" });
  expect(await aplicarQuadro(preparar())).toMatchObject({ ok: false });
  mocks.ler.mockResolvedValueOnce({ ...anterior, colunas: ["Orçamento"] });
  expect(await aplicarQuadro(preparar())).toMatchObject({ ok: false });
  expect(mocks.rpc).not.toHaveBeenCalled();
});
it("não descarta uma coluna repetida em silêncio", async () => {
  const dados = preparar();
  dados.set(
    "quadro",
    JSON.stringify({ ...proposta, etapas: [...proposta.etapas, proposta.etapas[0]] }),
  );
  expect(await aplicarQuadro(dados)).toMatchObject({ ok: false });
  expect(mocks.rpc).not.toHaveBeenCalled();
});
it.each([true, false])(
  "grava a revisão pelo caminho nativo e audita a origem, com assistente %s",
  async (ativo) => {
    const fd = preparar();
    if (!ativo) {
      for (const k of ["quadro_da_aba", "organizacao_da_aba", "usuario_da_aba"]) fd.delete(k);
      fd.set("origem", "pacote");
    }
    await expect(aplicarQuadro(fd)).rejects.toThrow("redirecionou");
    expect(mocks.rpc).toHaveBeenCalledWith(
      "fn_aplicar_quadro_do_onboarding",
      expect.objectContaining({
        p_organization_id: "empresa",
        p_pipeline_id: "funil",
        p_nome: proposta.nome,
      }),
    );
    expect(mocks.rpc.mock.calls[0]![1].p_etapas.map((e: { nome: string }) => e.nome)).toEqual(
      proposta.etapas.map((e) => e.nome),
    );
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "onboarding.quadro_montado",
        metadata: expect.objectContaining({ origem: ativo ? "ia" : "pacote" }),
      }),
    );
  },
);
