/**
 * A linha do gasto e o cruzamento com o funil (gap G6) — as regras puras.
 *
 * O que se mede aqui é o que a medição NÃO pode errar em silêncio:
 *   - a conversão de moeda tem fator de CASA, não palpite (o JPY é 0);
 *   - `null` é ausência, não zero — a campanha que não veiculou não tem
 *     "custo por resultado de 0", ela não tem a métrica;
 *   - o cruzamento é por `campaign_id` do `source_metadata`: negócio sem
 *     campanha não entra em lugar nenhum, e campanha sem negócio não inventa
 *     contagem;
 *   - ROAS e receita só somam na MESMA moeda — diferente é `null`, nunca
 *     câmbio inventado;
 *   - denominador zero devolve `null`, e não `Infinity`.
 */
import { describe, expect, it } from "vitest";

import type { LinhaDeInsightCrua } from "./insights";
import {
  medirCampanhaDaMeta,
  moedaDaConta,
  montarLinhasDeGasto,
  gastoParaCentavos,
  type LinhaDeSnapshotDoGasto,
  type NegocioParaMedicao,
} from "./gasto-de-campanha";

function insight(parte: Partial<LinhaDeInsightCrua>): LinhaDeInsightCrua {
  return { campaign_id: "cmp-1", campaign_name: "Campanha A", ...parte };
}

describe("gastoParaCentavos — o fator da moeda", () => {
  it("US/BRL/EUR: duas casas, arredondado", () => {
    expect(gastoParaCentavos(12.34, "USD")).toBe(1234);
    expect(gastoParaCentavos(12.345, "USD")).toBe(1235); // arredonda para o inteiro mais próximo
    expect(gastoParaCentavos(99.999, "BRL")).toBe(10000);
  });

  it("JPY: moeda sem fração — o fator é zero, não duas casas", () => {
    // "12" ienes são 12, não 1200 — dez vezes o gasto real seria o defeito.
    expect(gastoParaCentavos(12, "JPY")).toBe(12);
    expect(gastoParaCentavos(1234, "JPY")).toBe(1234);
  });

  it("ausência vira 0 — o dia sem gasto é afirmação, não erro", () => {
    expect(gastoParaCentavos(null, "USD")).toBe(0);
  });
});

describe("montarLinhasDeGasto — a linha crua vira o payload do banco", () => {
  it("a ausência segue a doutrina: métrica que não veio é null, não 0", () => {
    const [linha] = montarLinhasDeGasto(
      [
        insight({
          spend: "0.00",
          // `results` SEM `values` — o achado 5 do `insights.ts`: a campanha
          // não veiculou e o `indicator` é que diz o que ela contaria.
          results: [{ indicator: "actions:onsite_conversion.messaging_conversation_started_7d" }],
        }),
      ],
      "act_1",
      "USD",
    );

    expect(linha).toMatchObject({
      contaId: "act_1",
      campanhaId: "cmp-1",
      nome: "Campanha A",
      gastoCents: 0,
      moeda: "USD",
    });
    expect(linha.impressoes).toBeNull();
    expect(linha.cliques).toBeNull();
    expect(linha.resultados).toBeNull();
    expect(linha.custoPorResultadoCents).toBeNull();
    expect(linha.metricaIndicador).toBe("actions:onsite_conversion.messaging_conversation_started_7d");
  });

  it("o `cost_per_result` da plataforma vira centavos da moeda da conta", () => {
    const [linha] = montarLinhasDeGasto(
      [insight({ spend: "50.00", cost_per_result: [{ indicator: "actions:lead", values: [{ value: "2.5" }] }], results: [{ values: [{ value: "20" }] }] })],
      "act_1",
      "BRL",
    );
    expect(linha.custoPorResultadoCents).toBe(250);
    expect(linha.resultados).toBe(20);
  });

  it("linha sem `campaign_id` não tem identidade para gravar", () => {
    const linhas = montarLinhasDeGasto([{ spend: "10" }], "act_1", "USD");
    expect(linhas).toEqual([]);
  });
});

describe("moedaDaConta", () => {
  it("devolve a moeda da conta e cai em USD quando ela não está na lista", () => {
    const contas = [
      { id: "act_1", nome: "A", moeda: "BRL", status: 1 },
      { id: "act_2", nome: "B", moeda: "USD", status: 1 },
    ];
    expect(moedaDaConta(contas, "act_1")).toBe("BRL");
    expect(moedaDaConta(contas, "act_inexistente")).toBe("USD");
  });
});

// ────────────────────────────────────────────────────────────────────────
// O cruzamento
// ────────────────────────────────────────────────────────────────────────

function snap(parte: Partial<LinhaDeSnapshotDoGasto> = {}): LinhaDeSnapshotDoGasto {
  return {
    contaId: "act_1",
    campanhaId: "cmp-1",
    nome: "Campanha A",
    gastoCents: 10_000,
    moeda: "USD",
    impressoes: 1000,
    cliques: 100,
    resultados: 50,
    custoPorResultadoCents: null,
    metricaIndicador: null,
    ...parte,
  };
}

function neg(parte: Partial<NegocioParaMedicao> = {}): NegocioParaMedicao {
  return {
    campanhaId: "cmp-1",
    status: "open",
    classificado: true,
    valorCents: null,
    moeda: "USD",
    ...parte,
  };
}

describe("medirCampanhaDaMeta — CPL/CPQL/CPA/ROAS", () => {
  it("CPL = gasto ÷ leads; CPQL = gasto ÷ qualificados; CPA = gasto ÷ ganhos", () => {
    const { campanhas, totais } = medirCampanhaDaMeta([snap()], [
      neg(),
      neg(),
      neg({ status: "won", valorCents: 25_000 }),
    ]);

    const [c] = campanhas;
    expect(c.gastoCents).toBe(10_000);
    expect(c.leads).toBe(3);
    expect(c.leadsQualificados).toBe(3);
    expect(c.ganhos).toBe(1);
    expect(c.cplCents).toBe(Math.round(10_000 / 3));
    expect(c.cpqlCents).toBe(Math.round(10_000 / 3));
    expect(c.cpaCents).toBe(10_000);
    // ROAS = 25.000 ÷ 10.000 — a moeda é a mesma das duas pontas.
    expect(c.receitaCents).toBe(25_000);
    expect(c.roas).toBe(2.5);

    expect(totais).toMatchObject({
      gastoCents: 10_000,
      leads: 3,
      leadsQualificados: 3,
      ganhos: 1,
      receitaCents: 25_000,
      roas: 2.5,
    });
  });

  it("o desqualificado não conta no CPQL — mas no CPL continua contando", () => {
    const { campanhas } = medirCampanhaDaMeta([snap()], [
      neg(),
      neg({ classificado: false }),
    ]);
    const [c] = campanhas;
    expect(c.leads).toBe(2);
    expect(c.leadsQualificados).toBe(1);
    expect(c.cplCents).toBe(5_000);
    expect(c.cpqlCents).toBe(10_000);
  });

  it("negócio SEM campanha não entra em lugar nenhum", () => {
    const { campanhas } = medirCampanhaDaMeta([snap()], [
      neg({ campanhaId: null }),
      neg({ campanhaId: "cmp-outra" }),
    ]);
    const [c] = campanhas;
    expect(c.leads).toBe(0);
    expect(c.cplCents).toBeNull(); // denominador zero → null, não 0
    expect(c.cpqlCents).toBeNull();
    expect(c.cpaCents).toBeNull();
    expect(c.roas).toBeNull();
  });

  it("receita em outra moeda da conta não soma no ROAS — soma mista seria câmbio inventado", () => {
    const { campanhas } = medirCampanhaDaMeta([snap()], [
      neg({ status: "won", valorCents: 25_000, moeda: "BRL" }),
    ]);
    const [c] = campanhas;
    expect(c.ganhos).toBe(1);
    expect(c.receitaCents).toBeNull();
    expect(c.roas).toBeNull();
  });

  it("receita com moeda AUSENTE também não soma", () => {
    const { campanhas } = medirCampanhaDaMeta([snap()], [
      neg({ status: "won", valorCents: null }),
    ]);
    const [c] = campanhas;
    expect(c.ganhos).toBe(1);
    expect(c.receitaCents).toBeNull();
    expect(c.roas).toBeNull();
  });

  it("dois dias somam o gasto; as métricas de volume também somam", () => {
    const { campanhas } = medirCampanhaDaMeta(
      [snap({ gastoCents: 4_000 }), snap({ gastoCents: 6_000, impressoes: null })],
      [neg({ status: "won", valorCents: 9_000 })],
    );
    const [c] = campanhas;
    expect(c.gastoCents).toBe(10_000);
    expect(c.impressoes).toBe(1000); // uma dia veio com, outra não — a que veio vale
    expect(c.cpaCents).toBe(10_000);
    expect(c.roas).toBe(0.9);
  });

  it("gasto zero: CPL/CPQL medem 0 (lead grátis), CPA e ROAS ficam null — sem divisão por zero", () => {
    const { campanhas } = medirCampanhaDaMeta([snap({ gastoCents: 0 })], [neg()]);
    const [c] = campanhas;
    // Zero ÷ 1 é ZERO medido, não ausência: a diferença é a doutrina da
    // `custoPorResultado` da casa — "—" é para métrica que não existe.
    expect(c.cplCents).toBe(0);
    expect(c.cpqlCents).toBe(0);
    expect(c.cpaCents).toBeNull(); // nenhum ganho no período
    expect(c.roas).toBeNull(); // sem receita para dividir
  });

  it("duas campanhas do mesmo conta somam no `totais`; as campanhas saem separadas", () => {
    const { campanhas, totais } = medirCampanhaDaMeta(
      [snap(), snap({ campanhaId: "cmp-2", nome: "Campanha B", gastoCents: 20_000 })],
      [neg(), neg({ campanhaId: "cmp-2", status: "won", valorCents: 100_000 })],
    );

    expect(campanhas).toHaveLength(2);
    expect(campanhas[0].campanhaId).toBe("cmp-1");
    expect(campanhas[1].campanhaId).toBe("cmp-2");
    expect(totais.gastoCents).toBe(30_000);
    expect(totais.leads).toBe(2);
    expect(totais.ganhos).toBe(1);
    expect(totais.receitaCents).toBe(100_000);
    expect(totais.cplCents).toBe(15_000);
    expect(totais.cpaCents).toBe(30_000);
    expect(totais.roas).toBe(100_000 / 30_000);
  });
});
