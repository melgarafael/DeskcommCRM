/**
 * ORDENAR POR COLUNA NA TABELA DE CAMPANHAS (#3911, item 2).
 *
 * ─── O que este arquivo trava ───────────────────────────────────────────────
 *
 * A tabela já abria pela campanha mais recente (#3921) e já lembrava a escolha
 * do seletor (#4480). O item 2 da issue pede o OUTRO caminho de controle —
 * **clique no cabeçalho da coluna** — com as ordens por métrica que o seletor
 * não tinha: maior valor gasto, mais resultados e menor custo por resultado.
 *
 * Duas regras valem para toda coluna e são asserção, não detalhe:
 *
 *   1. **Ausência vai para o FIM, nas DUAS direções.** Inverter o sinal inteiro
 *      mandaria `gasto: null` para o topo do "menor gasto" e a campanha que não
 *      veiculou — a linha de que menos se sabe — seria a primeira que se lê.
 *   2. **Empate preserva a ordem de entrada.** `sort` é estável por
 *      especificação, e a tabela depende disso para não "pular" entre renders.
 */
import { describe, expect, it } from "vitest";

import {
  CRITERIOS_DE_ORDENACAO,
  direcaoDoCriterio,
  ORDEM_DA_COLUNA,
  ORDEM_PADRAO,
  ordenarCampanhas,
  proximoCriterioDaColuna,
  type CriterioDeOrdenacao,
} from "@/lib/plataformas-de-anuncio/meta/tabela-de-campanhas";
import type { LinhaDeCampanha } from "@/lib/plataformas-de-anuncio/types";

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
    impressoes: null,
    alcance: null,
    cpm: null,
    ctr: null,
    connectRate: null,
    frequencia: null,
    cpc: null,
    hookRate: null,
    thruPlays: null,
    ...ajustes,
  };
}

function ids(linhas: readonly LinhaDeCampanha[]): string[] {
  return linhas.map((l) => l.campanhaId);
}

describe("a tabela abre pela mais recente sem ninguém clicar", () => {
  it("ordem padrão é `mais_recentes`, e é o que a função faz sem critério", () => {
    expect(ORDEM_PADRAO).toBe("mais_recentes");

    // Entrada na ordem da plataforma: das antigas para as novas.
    const daPlataforma = [
      linha("antiga", { criadaEm: "2024-01-09T11:00:00+0000" }),
      linha("do-meio", { criadaEm: "2026-03-02T08:15:00+0000" }),
      linha("nova", { criadaEm: "2026-08-14T09:31:10+0000" }),
    ];

    expect(ids(ordenarCampanhas(daPlataforma))).toEqual(["nova", "do-meio", "antiga"]);
  });
});

describe("clique no cabeçalho: a primeira ordem é a útil, a segunda inverte", () => {
  it("Valor Gasto começa pelo maior e inverte para o menor", () => {
    expect(proximoCriterioDaColuna("gasto", ORDEM_PADRAO)).toBe("gasto_maior");
    expect(proximoCriterioDaColuna("gasto", "gasto_maior")).toBe("gasto_menor");
    expect(proximoCriterioDaColuna("gasto", "gasto_menor")).toBe("gasto_maior");
  });

  it("Custo por Resultado começa pelo MENOR — o clique não é 'descendente', é o útil", () => {
    expect(proximoCriterioDaColuna("custo", ORDEM_PADRAO)).toBe("custo_menor");
    expect(proximoCriterioDaColuna("custo", "custo_menor")).toBe("custo_maior");
  });

  it("Início começa pelo mais recente e inverte", () => {
    expect(proximoCriterioDaColuna("inicio", ORDEM_PADRAO)).toBe("inicio_recente");
    expect(proximoCriterioDaColuna("inicio", "inicio_recente")).toBe("inicio_antiga");
  });

  it("Resultado começa pelo maior", () => {
    expect(proximoCriterioDaColuna("resultado", ORDEM_PADRAO)).toBe("resultado_maior");
    expect(proximoCriterioDaColuna("resultado", "resultado_maior")).toBe("resultado_menor");
  });

  it("`gasto_maior` põe o maior gasto em primeiro e `gasto_menor` inverte", () => {
    const linhas = [
      linha("pouco", { gasto: 10 }),
      linha("muito", { gasto: 900 }),
      linha("meio", { gasto: 120 }),
    ];

    expect(ids(ordenarCampanhas(linhas, "gasto_maior"))).toEqual(["muito", "meio", "pouco"]);
    expect(ids(ordenarCampanhas(linhas, "gasto_menor"))).toEqual(["pouco", "meio", "muito"]);
  });

  it("`resultado_maior` e `custo_menor` leem o resultado da linha", () => {
    const linhas = [
      linha("caro", { resultado: { valor: 3, custoPorResultado: 90, indicador: "lead" } }),
      linha("barato", { resultado: { valor: 11, custoPorResultado: 12, indicador: "lead" } }),
      linha("meio", { resultado: { valor: 7, custoPorResultado: 40, indicador: "lead" } }),
    ];

    expect(ids(ordenarCampanhas(linhas, "resultado_maior"))).toEqual(["barato", "meio", "caro"]);
    expect(ids(ordenarCampanhas(linhas, "custo_menor"))).toEqual(["barato", "meio", "caro"]);
    expect(ids(ordenarCampanhas(linhas, "custo_maior"))).toEqual(["caro", "meio", "barato"]);
  });
});

describe("ausência vai para o fim nas DUAS direções", () => {
  const comAusencia = [
    linha("sem-gasto", { gasto: null }),
    linha("gastou-100", { gasto: 100 }),
    linha("gastou-5", { gasto: 5 }),
  ];

  it("`gasto_maior`: a linha sem gasto é a última", () => {
    expect(ids(ordenarCampanhas(comAusencia, "gasto_maior"))).toEqual([
      "gastou-100",
      "gastou-5",
      "sem-gasto",
    ]);
  });

  it("`gasto_menor`: a linha sem gasto continua sendo a última", () => {
    expect(ids(ordenarCampanhas(comAusencia, "gasto_menor"))).toEqual([
      "gastou-5",
      "gastou-100",
      "sem-gasto",
    ]);
  });

  it("custo por resultado ausente também fica no fim, nas duas ordens", () => {
    const linhas = [
      linha("sem-custo", { resultado: { valor: 4, custoPorResultado: null, indicador: null } }),
      linha("custo-alto", { resultado: { valor: 2, custoPorResultado: 80, indicador: "lead" } }),
      linha("custo-baixo", { resultado: { valor: 9, custoPorResultado: 10, indicador: "lead" } }),
    ];

    expect(ids(ordenarCampanhas(linhas, "custo_menor"))).toEqual([
      "custo-baixo",
      "custo-alto",
      "sem-custo",
    ]);
    expect(ids(ordenarCampanhas(linhas, "custo_maior"))).toEqual([
      "custo-alto",
      "custo-baixo",
      "sem-custo",
    ]);
  });

  it("data de início ausente fica no fim — a linha de que menos se sabe não vai ao topo", () => {
    const linhas = [
      linha("sem-inicio", { criadaEm: "2026-09-01T00:00:00+0000", iniciadaEm: null }),
      linha("comecou-antes", { iniciadaEm: "2024-05-01T00:00:00+0000", criadaEm: "2024-05-01T00:00:00+0000" }),
      linha("comecou-depois", { iniciadaEm: "2026-07-01T00:00:00+0000", criadaEm: "2026-07-01T00:00:00+0000" }),
    ];

    expect(ids(ordenarCampanhas(linhas, "inicio_recente"))).toEqual([
      "comecou-depois",
      "comecou-antes",
      "sem-inicio",
    ]);
    expect(ids(ordenarCampanhas(linhas, "inicio_antiga"))).toEqual([
      "comecou-antes",
      "comecou-depois",
      "sem-inicio",
    ]);
  });
});

describe("Início ordena pelo `start_time`, não pela data de criação", () => {
  it("a campanha criada antes e que começou depois vem primeiro", () => {
    const linhas = [
      // Criada em 2024, começou em 2026: pela criação seria a mais antiga.
      linha("criada-antes-comecou-depois", {
        criadaEm: "2024-01-10T00:00:00+0000",
        iniciadaEm: "2026-08-01T00:00:00+0000",
      }),
      linha("criada-depois-comecou-antes", {
        criadaEm: "2026-02-10T00:00:00+0000",
        iniciadaEm: "2026-02-11T00:00:00+0000",
      }),
    ];

    expect(ids(ordenarCampanhas(linhas, "inicio_recente"))).toEqual([
      "criada-antes-comecou-depois",
      "criada-depois-comecou-antes",
    ]);
  });
});

describe("empate preserva a ordem de entrada", () => {
  it("três linhas com o mesmo gasto saem na ordem em que chegaram", () => {
    const linhas = [linha("a", { gasto: 50 }), linha("b", { gasto: 50 }), linha("c", { gasto: 50 })];
    expect(ids(ordenarCampanhas(linhas, "gasto_maior"))).toEqual(["a", "b", "c"]);
    expect(ids(ordenarCampanhas(linhas, "gasto_menor"))).toEqual(["a", "b", "c"]);
  });

  it("três linhas com a mesma data de início saem na ordem em que chegaram", () => {
    const mesmaData = "2026-05-05T00:00:00+0000";
    const linhas = [
      linha("a", { iniciadaEm: mesmaData }),
      linha("b", { iniciadaEm: mesmaData }),
      linha("c", { iniciadaEm: mesmaData }),
    ];
    expect(ids(ordenarCampanhas(linhas, "inicio_recente"))).toEqual(["a", "b", "c"]);
    expect(ids(ordenarCampanhas(linhas, "inicio_antiga"))).toEqual(["a", "b", "c"]);
  });
});

describe("o vocabulário de ordens não pode divergir entre lista, colunas e direção", () => {
  it("toda ordem de coluna está na lista de ordens válidas", () => {
    const daColuna = Object.values(ORDEM_DA_COLUNA).flatMap((ordens) => [
      ordens.primeiro,
      ordens.segundo,
    ]);
    for (const criterio of daColuna) {
      expect(CRITERIOS_DE_ORDENACAO, criterio).toContain(criterio);
    }
    // O padrão também é válido, e a lista não repete nada.
    expect(CRITERIOS_DE_ORDENACAO).toContain(ORDEM_PADRAO);
    expect(new Set(CRITERIOS_DE_ORDENACAO).size).toBe(CRITERIOS_DE_ORDENACAO.length);
  });

  it("a direção que o cabeçalho anuncia é a direção que a tabela desenha", () => {
    expect(direcaoDoCriterio("mais_recentes")).toBe("desc");
    expect(direcaoDoCriterio("mais_antigas")).toBe("asc");
    expect(direcaoDoCriterio("gasto_maior")).toBe("desc");
    expect(direcaoDoCriterio("gasto_menor")).toBe("asc");
    expect(direcaoDoCriterio("custo_menor")).toBe("asc");
    expect(direcaoDoCriterio("custo_maior")).toBe("desc");
    expect(direcaoDoCriterio("inicio_recente")).toBe("desc");
    expect(direcaoDoCriterio("inicio_antiga")).toBe("asc");
  });

  it("ordem desconhecida continua caindo na padrão, e não na ordem de entrada", () => {
    const linhas = [
      linha("antiga", { criadaEm: "2024-01-09T11:00:00+0000" }),
      linha("nova", { criadaEm: "2026-08-14T09:31:10+0000" }),
    ];
    const invalida = "gasto" as unknown as CriterioDeOrdenacao;
    expect(ids(ordenarCampanhas(linhas, invalida))).toEqual(["nova", "antiga"]);
  });
});
