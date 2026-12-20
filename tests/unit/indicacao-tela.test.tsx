import { readFileSync } from "node:fs";
import path from "node:path";

import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { CartaoDeIndicacao } from "@/components/cobranca/CartaoDeIndicacao";
import { codigoDeIndicacao, type RelatorioDoIndicador } from "@/lib/cobranca/indicacao";

const EMPRESA = "0b7c1f2e-1111-4a2b-9c3d-4e5f60718293";
const OUTRA = "9f8e7d6c-2222-4b3c-8d4e-5f6071829304";

const relatorio: RelatorioDoIndicador = {
  codigo: codigoDeIndicacao(EMPRESA),
  indicadas: [{ id: OUTRA, nome: "Empresa Indicada" }],
  linhas: [
    {
      organizacaoId: OUTRA,
      organizacaoNome: "Empresa Indicada",
      estado: "ativa",
      periodoPagoDesde: "2026-11-01T00:00:00.000Z",
      plano: "Mensal",
      precoCents: 4990,
      moeda: "BRL",
      paga: true,
      comissaoCents: 998,
    },
  ],
  resumo: [{ moeda: "BRL", assinaturasPagas: 1, baseCents: 4990, comissaoCents: 998 }],
};

describe("tela de indicação — o link e o relatório da empresa-cliente", () => {
  it("mostra o link, a indicada, se a assinatura está paga e a comissão — sem o dono de ninguém", () => {
    const { container } = render(
      <CartaoDeIndicacao
        link={`https://exemplo.test/signup?indica=${codigoDeIndicacao(EMPRESA)}`}
        relatorio={relatorio}
        idioma="pt-BR"
      />,
    );

    expect(screen.getByDisplayValue(/signup\?indica=IND/)).toBeInTheDocument();
    expect(screen.getByText("Empresa Indicada")).toBeInTheDocument();
    expect(screen.getByText("Sim")).toBeInTheDocument();
    expect(screen.getAllByText(/9,98/)).toHaveLength(2); // a linha e o "a receber"
    // Decisão 481-B: os donos das empresas aparecem só para quem revende.
    expect(container.textContent).not.toMatch(/Dono/);
  });

  it("a página de plano e cobrança chama linkDeIndicacao e relatorioDoIndicador", () => {
    const pagina = readFileSync(
      path.resolve(__dirname, "../../app/app/settings/billing/page.tsx"),
      "utf-8",
    );
    expect(pagina).toMatch(/linkDeIndicacao/);
    expect(pagina).toMatch(/relatorioDoIndicador/);
    expect(pagina).toMatch(/CartaoDeIndicacao/);
  });
});
