import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ post: vi.fn(), refresh: vi.fn(), showApiError: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: h.refresh }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
vi.mock("@/lib/api/client", () => ({ apiClient: { post: h.post, patch: vi.fn() } }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: h.showApiError }));

import { IndicacoesDaCobranca } from "@/app/admin/(protected)/cobranca/_indicacoes";
import type { IndicacaoDaLista, RepasseDaIndicacao } from "@/lib/cobranca/indicacao";

const INDICADORA = "0b7c1f2e-1111-4a2b-9c3d-4e5f60718293";
const INDICADA = "9f8e7d6c-2222-4b3c-8d4e-5f6071829304";
const ATOR = "aaaaaaaa-0000-4000-8000-000000000001";

const indicacoes: IndicacaoDaLista[] = [
  {
    codigo: "IND0B7C1F2E11",
    em: "2026-11-01T00:00:00.000Z",
    indicadora: { id: INDICADORA, nome: "Indicadora", dono: { id: "dono-1", email: "ind@exemplo.test" } },
    indicada: { id: INDICADA, nome: "Empresa Indicada", dono: { id: "dono-2", email: "i@exemplo.test" } },
    comissao: {
      organizacaoId: INDICADA,
      organizacaoNome: "Empresa Indicada",
      estado: "ativa",
      periodoPagoDesde: "2026-11-02T00:00:00.000Z",
      plano: "Mensal",
      precoCents: 4990,
      moeda: "BRL",
      paga: true,
      comissaoCents: 998,
    },
  },
];

const repasseNovembro: RepasseDaIndicacao[] = [
  {
    id: "r-1",
    indicadorOrganizationId: INDICADORA,
    competencia: "2026-11",
    valorCents: 998,
    moeda: "BRL",
    pagoEm: "2026-12-05",
    marcadoPor: ATOR,
    createdAt: "2026-12-05T10:00:00Z",
  },
];

function montar(repasses: RepasseDaIndicacao[] | null) {
  return render(
    <IndicacoesDaCobranca
      indicacoes={indicacoes}
      repasses={repasses}
      hoje="2026-12-17"
      competenciaAtual="2026-12"
      base="https://crm.exemplo.test"
      idioma="pt-BR"
    />,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  h.post.mockResolvedValue({ data: { id: "r-novo", ja_existia: false } });
});
afterEach(cleanup);

describe("aba Indicações — marcar repasse e ver histórico", () => {
  it("⭐ separa 'a pagar neste mês' do que já foi pago e mostra o total já repassado", () => {
    montar(repasseNovembro);

    expect(screen.getByText("A pagar neste mês")).toBeInTheDocument();
    expect(screen.getByText("Já pago neste mês")).toBeInTheDocument();
    expect(screen.getByText("Total já pago")).toBeInTheDocument();
    // 9,98 aparece na linha da comissão, no "a pagar" e no total já pago.
    expect(screen.getAllByText(/9,98/).length).toBeGreaterThanOrEqual(3);
    expect(screen.getByText("Histórico de repasses")).toBeInTheDocument();
    expect(screen.getByText("2026-11")).toBeInTheDocument();
    expect(screen.getByText(/Pago em/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Marcar como pago" })).toBeEnabled();
  });

  it("⭐ marca o mês com valor e data e envia o corpo certo para a rota", async () => {
    const u = userEvent.setup();
    montar(repasseNovembro);

    await u.click(screen.getByRole("button", { name: "Marcar como pago" }));

    await waitFor(() =>
      expect(h.post).toHaveBeenCalledWith("/api/v1/admin/cobranca/indicacoes/repasses", {
        indicador_organization_id: INDICADORA,
        competencia: "2026-12",
        valor_cents: 998,
        moeda: "BRL",
        pago_em: "2026-12-17",
      }),
    );
    expect(h.refresh).toHaveBeenCalled();
  });

  it("⭐ mês já pago mostra o estado e não deixa clicar de novo; trocar o mês libera", async () => {
    const repasseDezembro: RepasseDaIndicacao = { ...repasseNovembro[0]!, id: "r-2", competencia: "2026-12", pagoEm: "2026-12-17" };
    montar([...repasseNovembro, repasseDezembro]);

    expect(screen.getByRole("button", { name: "Mês já pago" })).toBeDisabled();
    expect(screen.getByText(/não é duplicado/)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Mês de referência"), { target: { value: "2026-10" } });
    const botao = await screen.findByRole("button", { name: "Marcar como pago" });
    expect(botao).toBeEnabled();
  });

  it("valor inválido não chama a rota", async () => {
    const u = userEvent.setup();
    montar(repasseNovembro);
    await u.clear(screen.getByLabelText("Valor pago"));
    await u.type(screen.getByLabelText("Valor pago"), "0");
    await u.click(screen.getByRole("button", { name: "Marcar como pago" }));
    expect(h.post).not.toHaveBeenCalled();
  });

  it("falha na leitura dos repasses aparece na tela sem esconder as indicações", () => {
    montar(null);
    expect(screen.getByText("Não foi possível carregar os repasses agora.")).toBeInTheDocument();
    expect(screen.getByText("Empresa Indicada")).toBeInTheDocument();
  });
});
