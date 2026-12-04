/**
 * #5613 — o aviso e o card do pagamento manual dizem o dia do calendário.
 *
 * O caso que o mantenedor mediu: pagamento em 03/12, plano mensal, fim gravado
 * como `2027-01-03T00:00Z`. Num navegador em São Paulo esse instante é 02/01 às
 * 21h; o aviso mostrava «vale até 02/01/2027». A regra é exibir o DIA civil que
 * o dono entende como fim do período (a data UTC gravada pela rota), não o dia
 * que sobra depois de cortar o instante no fuso do navegador.
 */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  post: vi.fn(),
  refresh: vi.fn(),
  invalidate: vi.fn(),
  sucesso: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: h.refresh }) }));
vi.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({ invalidateQueries: h.invalidate }) }));
vi.mock("sonner", () => ({ toast: { success: h.sucesso, error: vi.fn() } }));
vi.mock("@/lib/api/client", () => ({ apiClient: { post: h.post, patch: vi.fn(), delete: vi.fn() } }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));
vi.mock("@/lib/clipboard", () => ({ copyToClipboard: vi.fn() }));

import { CardDeCobranca, type AssinaturaDoCard } from "@/components/admin/tenants/CardDeCobranca";

const ORG = "eeeeeeee-0000-4000-8000-000000000001";
const PLANO = { id: "cccccccc-0000-4000-8000-000000000001", nome: "Básico", arquivado_em: null };
const EM_TESTE = {
  plano_id: PLANO.id,
  estado: "trial" as const,
  trial_ate: "2026-12-17T12:00:00Z",
  prazo_extra_ate: null,
  provedor: null,
  plano_agendado_id: null,
  proximo_vencimento: null,
  pagamento_manual_em: null,
};
const PAGO_A_MAO = {
  ...EM_TESTE,
  estado: "ativa" as const,
  trial_ate: "2026-12-17T12:00:00Z",
  proximo_vencimento: "2027-01-03T00:00:00.000Z",
  pagamento_manual_em: "2026-12-03",
};

const originalTz = process.env.TZ;
beforeAll(() => {
  // O bug só aparece no fuso do mantenedor; em UTC o mesmo instante já cai no
  // dia 03 e o teste passaria sem consertar nada.
  process.env.TZ = "America/Sao_Paulo";
});
afterAll(() => {
  process.env.TZ = originalTz;
});
beforeEach(() => {
  vi.clearAllMocks();
  h.post.mockResolvedValue({ data: {} });
});
afterEach(cleanup);

const card = (assinatura: AssinaturaDoCard) =>
  render(
    <CardDeCobranca
      orgId={ORG}
      planos={[PLANO]}
      assinatura={assinatura}
      suspensaPorCobranca={false}
      rotuloAntigo={null}
    />,
  );

describe("#5613 — data do aviso e do card no pagamento manual", () => {
  it("⭐ o aviso mostra 03/01/2027, não 02/01/2027, com o navegador em São Paulo", async () => {
    const u = userEvent.setup();
    h.post.mockResolvedValueOnce({ data: { periodo_fim: "2027-01-03T00:00:00.000Z" } });
    card(EM_TESTE);

    await u.type(screen.getByLabelText("Valor recebido"), "1500");
    await u.type(screen.getByLabelText("Dia do pagamento"), "2026-12-03");
    await u.click(screen.getByRole("button", { name: "Registrar pagamento" }));

    await waitFor(() =>
      expect(h.sucesso).toHaveBeenCalledWith("Pagamento registrado. A assinatura vale até 03/01/2027."),
    );
  });

  it("⭐ ativa com pagamento manual mostra «Pago até 03/01/2027» e esconde o teste grátis", () => {
    card(PAGO_A_MAO);
    expect(screen.getByText("Pago até")).toBeTruthy();
    expect(screen.getByText("03/01/2027")).toBeTruthy();
    expect(screen.queryByText("Teste grátis até")).toBeNull();
  });

  it("trial continua mostrando o teste; provedor em atraso não vira «Pago até»", () => {
    card(EM_TESTE);
    expect(screen.getByText("Teste grátis até")).toBeTruthy();
    cleanup();

    card({
      ...EM_TESTE,
      estado: "em_atraso" as const,
      trial_ate: null,
      provedor: "stripe",
      proximo_vencimento: "2026-11-01T12:00:00Z",
      pagamento_manual_em: null,
    });
    expect(screen.getByText("Em atraso")).toBeTruthy();
    expect(screen.queryByText("Pago até")).toBeNull();
  });
});