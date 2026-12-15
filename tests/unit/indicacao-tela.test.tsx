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
  indicadora: {
    id: EMPRESA,
    nome: "Empresa Indicadora",
    dono: { id: "dono-1", email: "dono@indicadora.test" },
  },
  indicadas: [
    {
      id: OUTRA,
      nome: "Empresa Indicada",
      dono: { id: "dono-2", email: "dono@indicada.test" },
    },
  ],
  linhas: [],
  resumo: [],
};

describe("tela de indicação — o link e o relatório da empresa-cliente", () => {
  it("mostra o link, a indicadora, a indicada e o dono de cada uma", () => {
    render(
      <CartaoDeIndicacao
        link={`https://exemplo.test/signup?indica=${codigoDeIndicacao(EMPRESA)}`}
        relatorio={relatorio}
        idioma="pt-BR"
      />,
    );

    expect(screen.getByDisplayValue(/signup\?indica=IND/)).toBeInTheDocument();
    expect(screen.getByText("Empresa Indicadora")).toBeInTheDocument();
    expect(screen.getByText("dono@indicadora.test")).toBeInTheDocument();
    expect(screen.getByText("Empresa Indicada")).toBeInTheDocument();
    expect(screen.getByText("dono@indicada.test")).toBeInTheDocument();
    expect(screen.getByText("Dono da indicadora")).toBeInTheDocument();
    expect(screen.getByText("Dono da indicada")).toBeInTheDocument();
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
