/**
 * O CLIQUE NO CABEÇALHO DA COLUNA, NA TELA (#3911, item 2).
 *
 * O teste de lib (`meta-ads-ordem-por-coluna.test.ts`) prova a conta; este prova
 * que ela CHEGA à tabela pelo caminho novo: o cabeçalho é botão, o `aria-sort`
 * conta a direção para quem usa leitor de tela, o seletor de cima continua de
 * acordo com a coluna escolhida e a escolha sobrevive ao remonte.
 *
 * Sem rede e sem i18n: `useT` é o dublê identidade, então o rótulo na tela é a
 * própria chave em português.
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TabelaDeCampanhas } from "@/app/app/ads/meta/_components/TabelaDeCampanhas";
import type { LinhaDeCampanha } from "@/lib/plataformas-de-anuncio/types";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));

const CHAVE = "meta-ads:ordem-das-campanhas:v1";

function linha(campanhaId: string, ajustes: Partial<LinhaDeCampanha> = {}): LinhaDeCampanha {
  return {
    campanhaId,
    nome: campanhaId,
    status: "ACTIVE",
    veiculacao: "ACTIVE",
    objetivo: "OUTCOME_LEADS",
    criadaEm: "2026-01-01T00:00:00+0000",
    iniciadaEm: "2026-01-02T00:00:00+0000",
    resultado: { valor: null, custoPorResultado: null, indicador: null },
    gasto: null,
    impressoes: 100,
    alcance: 80,
    cpm: 5,
    ctr: 1,
    connectRate: null,
    frequencia: 1.2,
    cpc: 0.5,
    hookRate: null,
    thruPlays: null,
    ...ajustes,
  };
}

/** A ordem em que os nomes aparecem no corpo da tabela. */
function nomesNaTela(): string[] {
  const corpo = screen.getAllByRole("rowgroup")[1];
  if (!corpo) throw new Error("esperava o corpo da tabela");
  return within(corpo)
    .getAllByRole("row")
    .map((linha) => (linha.textContent ?? "").trim());
}

function cabecalho(rotulo: string): HTMLElement {
  // Nome EXATO: `/Resultado/` casaria também com "Custo por Resultado".
  return screen.getByRole("columnheader", { name: rotulo });
}

function botaoDoCabecalho(rotulo: string): HTMLElement {
  return within(cabecalho(rotulo)).getByRole("button");
}

function seletor(): HTMLSelectElement {
  return screen.getByLabelText("Ordenar por") as HTMLSelectElement;
}

/** Três campanhas: a mais recente gasta o MENOS e não é a primeira da API. */
const LINHAS_NA_ORDEM_DA_API = [
  linha("Captação: janeiro", {
    criadaEm: "2024-01-09T11:00:00+0000",
    iniciadaEm: "2024-01-10T11:00:00+0000",
    gasto: 900,
    resultado: { valor: 2, custoPorResultado: 450, indicador: "lead" },
  }),
  linha("Cadastro: Agenda Cheia", {
    criadaEm: "2026-03-02T08:15:00+0000",
    iniciadaEm: "2026-03-03T08:15:00+0000",
    gasto: 120,
    resultado: { valor: 7, custoPorResultado: 17, indicador: "lead" },
  }),
  linha("Engajamento: Astra Mídia", {
    criadaEm: "2026-08-14T09:31:10+0000",
    iniciadaEm: "2026-08-15T09:31:10+0000",
    gasto: 10,
    resultado: { valor: 11, custoPorResultado: 0.9, indicador: "lead" },
  }),
];

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("sem clique, a tabela abre pela mais recente", () => {
  it("a campanha do dia é a primeira, e nenhum cabeçalho anuncia ordem", () => {
    render(<TabelaDeCampanhas linhas={LINHAS_NA_ORDEM_DA_API} moeda="BRL" />);

    expect(nomesNaTela()[0]).toContain("Engajamento: Astra Mídia");
    expect(nomesNaTela()[2]).toContain("Captação: janeiro");
    expect(seletor().value).toBe("mais_recentes");

    // `aria-sort` mora no `th`; "none" é o estado de quem não foi clicado.
    for (const rotulo of ["Início", "Resultado", "Custo por Resultado", "Valor Gasto"]) {
      expect(cabecalho(rotulo).getAttribute("aria-sort"), rotulo).toBe("none");
    }
  });
});

describe("clicar no cabeçalho ordena, e clicar de novo inverte", () => {
  it("Valor Gasto: primeiro clique põe o maior gasto no topo", () => {
    render(<TabelaDeCampanhas linhas={LINHAS_NA_ORDEM_DA_API} moeda="BRL" />);

    fireEvent.click(botaoDoCabecalho("Valor Gasto"));

    expect(nomesNaTela()[0]).toContain("Captação: janeiro");
    expect(nomesNaTela()[2]).toContain("Engajamento: Astra Mídia");
    expect(cabecalho("Valor Gasto").getAttribute("aria-sort")).toBe("descending");
    // Um estado só: o seletor de cima conta a mesma escolha.
    expect(seletor().value).toBe("gasto_maior");
  });

  it("segundo clique no mesmo cabeçalho inverte, e o `aria-sort` acompanha", () => {
    render(<TabelaDeCampanhas linhas={LINHAS_NA_ORDEM_DA_API} moeda="BRL" />);

    fireEvent.click(botaoDoCabecalho("Valor Gasto"));
    fireEvent.click(botaoDoCabecalho("Valor Gasto"));

    expect(nomesNaTela()[0]).toContain("Engajamento: Astra Mídia");
    expect(nomesNaTela()[2]).toContain("Captação: janeiro");
    expect(cabecalho("Valor Gasto").getAttribute("aria-sort")).toBe("ascending");
    expect(seletor().value).toBe("gasto_menor");
  });

  it("Custo por Resultado abre pelo menor, que é o que se procura", () => {
    render(<TabelaDeCampanhas linhas={LINHAS_NA_ORDEM_DA_API} moeda="BRL" />);

    fireEvent.click(botaoDoCabecalho("Custo por Resultado"));

    expect(nomesNaTela()[0]).toContain("Engajamento: Astra Mídia");
    expect(cabecalho("Custo por Resultado").getAttribute("aria-sort")).toBe("ascending");
    expect(seletor().value).toBe("custo_menor");
  });

  it("trocar de coluna move a marca: só uma coluna fica ordenada", () => {
    render(<TabelaDeCampanhas linhas={LINHAS_NA_ORDEM_DA_API} moeda="BRL" />);

    fireEvent.click(botaoDoCabecalho("Valor Gasto"));
    fireEvent.click(botaoDoCabecalho("Resultado"));

    expect(cabecalho("Valor Gasto").getAttribute("aria-sort")).toBe("none");
    expect(cabecalho("Resultado").getAttribute("aria-sort")).toBe("descending");
    expect(nomesNaTela()[0]).toContain("Engajamento: Astra Mídia");
  });
});

describe("a linha sem data não sobe para o topo em nenhuma direção", () => {
  const SEM_DATA = [
    ...LINHAS_NA_ORDEM_DA_API,
    linha("Órfã: campanha apagada", {
      criadaEm: null,
      iniciadaEm: null,
      gasto: 50,
    }),
  ];

  it("na ordem padrão, a linha sem data é a última", () => {
    render(<TabelaDeCampanhas linhas={SEM_DATA} moeda="BRL" />);
    expect(nomesNaTela()[3]).toContain("Órfã: campanha apagada");
  });

  it("invertendo o Início, continua sendo a última", () => {
    render(<TabelaDeCampanhas linhas={SEM_DATA} moeda="BRL" />);

    fireEvent.click(botaoDoCabecalho("Início"));
    expect(cabecalho("Início").getAttribute("aria-sort")).toBe("descending");
    expect(nomesNaTela()[3]).toContain("Órfã: campanha apagada");

    fireEvent.click(botaoDoCabecalho("Início"));
    expect(cabecalho("Início").getAttribute("aria-sort")).toBe("ascending");
    expect(nomesNaTela()[0]).toContain("Captação: janeiro");
    expect(nomesNaTela()[3]).toContain("Órfã: campanha apagada");
  });

  it("ordenando por gasto, a linha sem data mas COM gasto entra pela métrica", () => {
    // Ausência de DATA não é ausência de GASTO: a linha tem 50 de gasto e é
    // ordenada por ele como qualquer outra. Quem não tem gasto é que vai ao fim.
    render(<TabelaDeCampanhas linhas={SEM_DATA} moeda="BRL" />);

    fireEvent.click(botaoDoCabecalho("Valor Gasto"));
    expect(nomesNaTela()[2]).toContain("Órfã: campanha apagada");
  });
});

describe("empate não embaralha a tela", () => {
  it("duas campanhas com o mesmo gasto saem na ordem em que chegaram", () => {
    render(
      <TabelaDeCampanhas
        linhas={[
          linha("primeira", { gasto: 70 }),
          linha("segunda", { gasto: 70 }),
          linha("terceira", { gasto: 70 }),
        ]}
        moeda="BRL"
      />,
    );

    fireEvent.click(botaoDoCabecalho("Valor Gasto"));

    expect(nomesNaTela()[0]).toContain("primeira");
    expect(nomesNaTela()[1]).toContain("segunda");
    expect(nomesNaTela()[2]).toContain("terceira");
  });
});

describe("a coluna escolhida sobrevive ao recarregamento", () => {
  it("escolher pelo cabeçalho grava a ordem, e o remonte a restaura", () => {
    const primeira = render(<TabelaDeCampanhas linhas={LINHAS_NA_ORDEM_DA_API} moeda="BRL" />);
    fireEvent.click(botaoDoCabecalho("Valor Gasto"));
    expect(window.localStorage.getItem(CHAVE)).toBe("gasto_maior");
    primeira.unmount();

    render(<TabelaDeCampanhas linhas={LINHAS_NA_ORDEM_DA_API} moeda="BRL" />);

    expect(seletor().value).toBe("gasto_maior");
    expect(cabecalho("Valor Gasto").getAttribute("aria-sort")).toBe("descending");
    expect(nomesNaTela()[0]).toContain("Captação: janeiro");
  });
});
