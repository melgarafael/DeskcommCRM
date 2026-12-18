import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  copiar: vi.fn(),
  sucesso: vi.fn(),
  erro: vi.fn(),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("sonner", () => ({ toast: { success: h.sucesso, error: h.erro } }));
vi.mock("@/lib/clipboard", () => ({ copyToClipboard: h.copiar }));
vi.mock("@/lib/api/client", () => ({ apiClient: { patch: vi.fn(), post: vi.fn() } }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));

import { PlanosDaInstalacao, type PlanoDaTela } from "./_planos";

const PLANO_BASICO: PlanoDaTela = {
  id: "11111111-1111-4111-8111-111111111111",
  nome: "Básico",
  preco_cents: 9900,
  moeda: "BRL",
  intervalo: "mes",
  trial_dias: 14,
  max_assentos: 5,
  max_canais: 1,
  teto_ia_usd_cents: null,
  padrao_no_cadastro: true,
  oferecido_ao_cliente: true,
  arquivado_em: null,
};

const PLANO_PRO: PlanoDaTela = {
  ...PLANO_BASICO,
  id: "22222222-2222-4222-8222-222222222222",
  nome: "Pro",
  preco_cents: 19900,
  padrao_no_cadastro: false,
};

beforeEach(() => {
  vi.clearAllMocks();
  h.copiar.mockResolvedValue(true);
});
afterEach(cleanup);

/**
 * #6425 — o botão «Copiar link de cadastro» de cada plano entrega o endereço
 * absoluto com o id do plano (`/signup?plano=ID`), que a tela de cadastro lê
 * em `selecionarPlanoDoLink` para já deixar o plano marcado.
 */
describe("Cobrança › Planos: copiar link de cadastro", () => {
  it("cada plano copia o link absoluto de /signup com o próprio id", async () => {
    const u = userEvent.setup();
    render(<PlanosDaInstalacao planos={[PLANO_BASICO, PLANO_PRO]} />);

    const botoes = screen.getAllByRole("button", { name: "Copiar link de cadastro" });
    expect(botoes).toHaveLength(2);

    await u.click(botoes[1]!);

    expect(h.copiar).toHaveBeenCalledTimes(1);
    const link = h.copiar.mock.calls[0]![0] as string;
    expect(link).toBe(`${window.location.origin}/signup?plano=${PLANO_PRO.id}`);

    const url = new URL(link);
    expect(url.origin).toBe(window.location.origin);
    expect(url.pathname).toBe("/signup");
    expect(url.searchParams.get("plano")).toBe(PLANO_PRO.id);
    expect(h.sucesso).toHaveBeenCalledWith("Link de cadastro copiado.");
  });

  it("o botão do outro plano usa o id daquele plano, não o do primeiro", async () => {
    const u = userEvent.setup();
    render(<PlanosDaInstalacao planos={[PLANO_BASICO, PLANO_PRO]} />);

    await u.click(screen.getAllByRole("button", { name: "Copiar link de cadastro" })[0]!);

    expect(h.copiar).toHaveBeenCalledWith(`${window.location.origin}/signup?plano=${PLANO_BASICO.id}`);
  });

  it("plano arquivado ou «Só você atribui» não oferece o link, que o cadastro recusaria", () => {
    const arquivado: PlanoDaTela = { ...PLANO_PRO, id: "33333333-3333-4333-8333-333333333333", arquivado_em: "2026-12-01T00:00:00Z" };
    const escondido: PlanoDaTela = { ...PLANO_PRO, id: "44444444-4444-4444-8444-444444444444", oferecido_ao_cliente: false };
    render(<PlanosDaInstalacao planos={[PLANO_BASICO, arquivado, escondido]} />);

    // Só o plano oferecido e não arquivado: é o que `lerPlanosDoCadastro` lê.
    expect(screen.getAllByRole("button", { name: "Copiar link de cadastro" })).toHaveLength(1);
  });
});
