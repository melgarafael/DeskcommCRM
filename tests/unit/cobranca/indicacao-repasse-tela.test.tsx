import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ post: vi.fn(), patch: vi.fn(), refresh: vi.fn(), showApiError: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: h.refresh }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
vi.mock("@/lib/api/client", () => ({ apiClient: { post: h.post, patch: h.patch } }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: h.showApiError }));

import { IndicacoesDaCobranca } from "@/app/admin/(protected)/cobranca/_indicacoes";
import { linhasDaComissao, type IndicacaoDaLista, type RepasseDaIndicacao } from "@/lib/cobranca/indicacao";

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
    indicadoraNome: "Indicadora",
    competencia: "2026-11",
    valorCents: 998,
    moeda: "BRL",
    pagoEm: "2026-12-05",
    marcadoPor: ATOR,
    estornadoEm: null,
    estornadoPor: null,
    createdAt: "2026-12-05T10:00:00Z",
  },
];

function montar(repasses: RepasseDaIndicacao[] | null, lista: IndicacaoDaLista[] = indicacoes) {
  return render(
    <IndicacoesDaCobranca
      indicacoes={lista}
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
  h.patch.mockResolvedValue({ data: { id: "r-1", ja_estornado: false } });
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

  it("⭐ o mês marcado como pago sai do 'a pagar', e o estorno o traz de volta", () => {
    const valorDe = (rotulo: string) => screen.getByText(rotulo).nextElementSibling;
    const dezembro = { ...repasseNovembro[0]!, competencia: "2026-12" };
    montar([dezembro]);
    expect(valorDe("A pagar neste mês")).toHaveTextContent(/^—$/);
    expect(valorDe("Já pago neste mês")).toHaveTextContent("9,98");
    cleanup();

    montar([{ ...dezembro, estornadoEm: "2026-12-06T10:00:00Z", estornadoPor: ATOR }]);
    expect(valorDe("A pagar neste mês")).toHaveTextContent("9,98");
    expect(valorDe("Já pago neste mês")).toHaveTextContent(/^—$/);
  });

  it("⭐ plano anual: um doze avos no 'a pagar' e no 'Valor pago', e o mês já pago fica como foi gravado", () => {
    const valorDe = (rotulo: string) => screen.getByText(rotulo).nextElementSibling;
    const [comissao] = linhasDaComissao([{ ...indicacoes[0]!.comissao!, plano: "Anual", precoCents: 120_000, intervalo: "ano" }]);
    const anual: IndicacaoDaLista[] = [{ ...indicacoes[0]!, comissao: comissao! }];
    const novembro = { ...repasseNovembro[0]!, valorCents: 24_000 };

    montar([novembro], anual);
    expect(valorDe("A pagar neste mês")).toHaveTextContent(/^R\$\s20,00$/);
    expect(screen.getByLabelText("Valor pago")).toHaveValue("20,00");
    expect(valorDe("Total já pago")).toHaveTextContent(/^R\$\s240,00$/);
    cleanup();

    montar([{ ...novembro, competencia: "2026-12" }], anual);
    expect(valorDe("A pagar neste mês")).toHaveTextContent(/^—$/);
    expect(valorDe("Já pago neste mês")).toHaveTextContent(/^R\$\s240,00$/);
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

  it("⭐ mês pago em real não bloqueia o mesmo mês em dólar: a moeda faz parte da chave", async () => {
    const u = userEvent.setup();
    const repasseDezembroBRL: RepasseDaIndicacao = {
      ...repasseNovembro[0]!,
      id: "r-2",
      competencia: "2026-12",
      pagoEm: "2026-12-17",
    };
    montar([...repasseNovembro, repasseDezembroBRL]);

    expect(screen.getByRole("button", { name: "Mês já pago" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Moeda"), { target: { value: "USD" } });
    const botao = await screen.findByRole("button", { name: "Marcar como pago" });
    expect(botao).toBeEnabled();

    await u.type(screen.getByLabelText("Valor pago"), "10,00");
    await u.click(botao);
    await waitFor(() =>
      expect(h.post).toHaveBeenCalledWith("/api/v1/admin/cobranca/indicacoes/repasses", {
        indicador_organization_id: INDICADORA,
        competencia: "2026-12",
        valor_cents: 1000,
        moeda: "USD",
        pago_em: "2026-12-17",
      }),
    );
  });

  it("⭐ estornar chama a rota com o id da linha e mantém o histórico", async () => {
    const u = userEvent.setup();
    montar(repasseNovembro);

    const botao = screen.getByRole("button", { name: "Estornar" });
    await u.click(botao);

    await waitFor(() =>
      expect(h.patch).toHaveBeenCalledWith("/api/v1/admin/cobranca/indicacoes/repasses", { id: "r-1" }),
    );
    expect(h.refresh).toHaveBeenCalled();
    expect(screen.getByText("2026-11")).toBeInTheDocument();
  });

  it("lançamento estornado aparece marcado e não oferece novo estorno", () => {
    montar([
      {
        ...repasseNovembro[0]!,
        estornadoEm: "2026-12-18T10:00:00Z",
        estornadoPor: ATOR,
      },
    ]);

    expect(screen.getByText("Estornado")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Estornar" })).not.toBeInTheDocument();
    expect(screen.getByText("2026-11")).toBeInTheDocument();
  });

  it("⭐ repasse de indicadora excluída continua visível pelo nome guardado, sem formulário", () => {
    montar(
      [
        {
          ...repasseNovembro[0]!,
          id: "r-excluida",
          indicadorOrganizationId: null,
          indicadoraNome: "Empresa Excluída",
          competencia: "2026-12",
        },
      ],
      [],
    );

    expect(screen.getByText("Empresa Excluída")).toBeInTheDocument();
    expect(screen.getByText("Indicadora excluída — o histórico continua visível.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Marcar como pago" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Estornar" })).toBeInTheDocument();
  });
});
