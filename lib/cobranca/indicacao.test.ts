/**
 * Programa de indicação do revendedor (#5618).
 *
 * O que este arquivo prende, e por quê:
 *   - o CÓDIGO é derivado do UUID da empresa-cliente (nada gravado, nada que o
 *     cliente possa forjar): dois cadastros diferentes nunca dão o mesmo link, e
 *     o mesmo cadastro sempre dá o mesmo;
 *   - a ATRIBUIÇÃO grava no cadastro da empresa nova (`organizations.settings`),
 *     preserva o que já estava lá e não sobrescreve quem chegou primeiro;
 *   - a COMISSÃO só existe para assinatura PAGA (`ativa` com
 *     `periodo_pago_desde`): teste grátis e atraso não geram nada a receber.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  agruparPorIndicadora,
  atribuirIndicacao,
  codigoDeIndicacao,
  comissaoCents,
  intervaloDoCodigo,
  lerIndicacao,
  linhasDaComissao,
  linkDeIndicacao,
  normalizarCodigoDeIndicacao,
  relatorioDasIndicacoes,
  relatorioDoIndicador,
  resumoDaComissao,
  type AssinaturaIndicada,
  type RepasseDaIndicacao,
} from "./indicacao";

const EMPRESA = "0b7c1f2e-1111-4a2b-9c3d-4e5f60718293";
const OUTRA = "9f8e7d6c-2222-4b3c-8d4e-5f6071829304";

describe("codigoDeIndicacao — o link é da empresa-cliente, e é derivado", () => {
  it("⭐ mesmo cadastro, mesmo código; cadastro diferente, código diferente", () => {
    expect(codigoDeIndicacao(EMPRESA)).toBe(codigoDeIndicacao(EMPRESA));
    expect(codigoDeIndicacao(EMPRESA)).not.toBe(codigoDeIndicacao(OUTRA));
  });

  it("⭐ o código é IND + 10 hex do UUID, em caixa alta (cabe num link, não é segredo)", () => {
    expect(codigoDeIndicacao(EMPRESA)).toBe("IND0B7C1F2E11");
    expect(codigoDeIndicacao(EMPRESA)).toMatch(/^IND[0-9A-F]{10}$/);
  });

  it("UUID torto não vira link: melhor nenhum código que um código que não resolve", () => {
    expect(codigoDeIndicacao("")).toBeNull();
    expect(codigoDeIndicacao("nao-e-uuid")).toBeNull();
    expect(codigoDeIndicacao("0b7c1f2e-1111-4a2b-9c3d")).toBeNull();
  });
});

describe("normalizarCodigoDeIndicacao — o que a URL trouxe", () => {
  it("⭐ aceita com e sem prefixo, com espaço e em caixa baixa", () => {
    expect(normalizarCodigoDeIndicacao(" ind0b7c1f2e11 ")).toBe("IND0B7C1F2E11");
    expect(normalizarCodigoDeIndicacao("0b7c1f2e11")).toBe("IND0B7C1F2E11");
  });

  it("recusa o que não é código: vazio, lixo, prefixo sozinho, hex de menos", () => {
    expect(normalizarCodigoDeIndicacao(undefined)).toBeNull();
    expect(normalizarCodigoDeIndicacao(null)).toBeNull();
    expect(normalizarCodigoDeIndicacao(42)).toBeNull();
    expect(normalizarCodigoDeIndicacao("")).toBeNull();
    expect(normalizarCodigoDeIndicacao("IND")).toBeNull();
    expect(normalizarCodigoDeIndicacao("IND0B7C1F")).toBeNull();
    expect(normalizarCodigoDeIndicacao("IND0B7C1F2EGG")).toBeNull();
  });
});

describe("intervaloDoCodigo — como se acha a empresa pelo código, sem tabela nova", () => {
  it("⭐ o intervalo cobre exatamente os UUIDs que começam pelo prefixo", () => {
    expect(intervaloDoCodigo("IND0B7C1F2E11")).toEqual({
      de: "0b7c1f2e-1100-0000-0000-000000000000",
      ate: "0b7c1f2e-11ff-ffff-ffff-ffffffffffff",
    });
  });

  it("o próprio UUID da empresa cai dentro do próprio intervalo", () => {
    const faixa = intervaloDoCodigo(codigoDeIndicacao(EMPRESA)!);
    expect(faixa).not.toBeNull();
    expect(EMPRESA >= faixa!.de && EMPRESA <= faixa!.ate).toBe(true);
  });

  it("código inválido não tem intervalo (a consulta nem acontece)", () => {
    expect(intervaloDoCodigo("INDXYZ")).toBeNull();
  });
});

describe("linkDeIndicacao — o endereço que a empresa-cliente repassa", () => {
  it("⭐ monta o link do cadastro com o código, sem barra dupla", () => {
    expect(linkDeIndicacao("https://crm.exemplo.com/", EMPRESA)).toBe(
      "https://crm.exemplo.com/signup?indica=IND0B7C1F2E11",
    );
    expect(linkDeIndicacao("https://crm.exemplo.com", EMPRESA)).toBe(
      "https://crm.exemplo.com/signup?indica=IND0B7C1F2E11",
    );
  });

  it("endereço quebrado ou empresa sem UUID: nenhum link", () => {
    expect(linkDeIndicacao("", EMPRESA)).toBeNull();
    expect(linkDeIndicacao("nao-e-url", EMPRESA)).toBeNull();
    expect(linkDeIndicacao("https://crm.exemplo.com", "x")).toBeNull();
  });
});

describe("lerIndicacao — o que ficou gravado no cadastro da empresa nova", () => {
  it("lê o marcador quando ele está inteiro", () => {
    expect(
      lerIndicacao({
        cobranca_signup_plan_id: "p1",
        indicacao: { codigo: "IND0B7C1F2E11", indicador_organization_id: EMPRESA, em: "2026-12-06T12:00:00.000Z" },
      }),
    ).toEqual({ codigo: "IND0B7C1F2E11", indicadorOrganizationId: EMPRESA, em: "2026-12-06T12:00:00.000Z" });
  });

  it("settings ausente, vazio ou pela metade: ninguém indicou esta empresa", () => {
    expect(lerIndicacao(null)).toBeNull();
    expect(lerIndicacao({})).toBeNull();
    expect(lerIndicacao({ indicacao: { codigo: "IND0B7C1F2E11" } })).toBeNull();
    expect(lerIndicacao("texto")).toBeNull();
  });
});

/** Dublê mínimo do client admin do Supabase: só o encadeamento que o módulo usa. */
function banco(opcoes: {
  indicador?: { id: string; display_name: string | null; status: string } | null;
  alvo?: { id: string; settings: Record<string, unknown> } | null;
  erroDeLeitura?: boolean;
  erroDeEscrita?: boolean;
}) {
  const chamadas: {
    tabela: string;
    filtros: Array<[string, unknown]>;
    update: Record<string, unknown> | null;
  }[] = [];

  const client = {
    from(tabela: string) {
      const registro = { tabela, filtros: [] as Array<[string, unknown]>, update: null as Record<string, unknown> | null };
      chamadas.push(registro);
      const q = {
        select: () => q,
        gte: (coluna: string, valor: unknown) => {
          registro.filtros.push([coluna, valor]);
          return q;
        },
        lte: (coluna: string, valor: unknown) => {
          registro.filtros.push([coluna, valor]);
          return q;
        },
        eq: (coluna: string, valor: unknown) => {
          registro.filtros.push([coluna, valor]);
          return q;
        },
        is: () => q,
        update: (dados: Record<string, unknown>) => {
          registro.update = dados;
          return q;
        },
        limit: () =>
          Promise.resolve({
            data: opcoes.erroDeLeitura ? null : opcoes.indicador ? [opcoes.indicador] : [],
            error: opcoes.erroDeLeitura ? { code: "57014" } : null,
          }),
        maybeSingle: () =>
          Promise.resolve({
            data: opcoes.erroDeLeitura ? null : tabela === "organizations" ? opcoes.alvo ?? null : null,
            error: opcoes.erroDeLeitura ? { code: "57014" } : null,
          }),
        then: undefined,
      };
      // O `update(...).eq(...)` do supabase-js é um thenable: aqui, o `.eq` já
      // resolve, então basta devolver o resultado da escrita.
      const resolvida = Object.assign(q, {
        eq: (coluna: string, valor: unknown) => {
          registro.filtros.push([coluna, valor]);
          if (registro.update) {
            return Promise.resolve({ data: null, error: opcoes.erroDeEscrita ? { code: "42501" } : null });
          }
          return q;
        },
      });
      return resolvida;
    },
  };
  return { client: client as never, chamadas };
}

const INDICADOR = { id: EMPRESA, display_name: "Empresa Que Indica", status: "active" };

describe("atribuirIndicacao — quem entrou pelo link fica ligado a quem indicou", () => {
  it("⭐ grava o marcador no cadastro da empresa nova e preserva o que já havia em settings", async () => {
    const { client, chamadas } = banco({
      indicador: INDICADOR,
      alvo: { id: OUTRA, settings: { cobranca_signup_plan_id: "plano-1" } },
    });
    const r = await atribuirIndicacao(client, { codigo: "IND0B7C1F2E11", organizacaoId: OUTRA, agora: new Date("2026-12-06T12:00:00.000Z") });
    expect(r).toEqual({ ok: true, indicador: { id: EMPRESA, nome: "Empresa Que Indica" }, mantida: false });

    const escrita = chamadas.find((c) => c.update !== null);
    expect(escrita?.update).toMatchObject({
      settings: {
        cobranca_signup_plan_id: "plano-1",
        indicacao: { codigo: "IND0B7C1F2E11", indicador_organization_id: EMPRESA, em: "2026-12-06T12:00:00.000Z" },
      },
    });
  });

  it("⭐ quem chegou primeiro manda: atribuição existente não é sobrescrita", async () => {
    const { client, chamadas } = banco({
      indicador: INDICADOR,
      alvo: {
        id: OUTRA,
        settings: { indicacao: { codigo: "IND1111111111", indicador_organization_id: "11111111-1111-4111-8111-111111111111", em: "2026-01-01T00:00:00.000Z" } },
      },
    });
    const r = await atribuirIndicacao(client, { codigo: "IND0B7C1F2E11", organizacaoId: OUTRA });
    expect(r).toEqual({ ok: true, indicador: { id: EMPRESA, nome: "Empresa Que Indica" }, mantida: true });
    expect(chamadas.some((c) => c.update !== null)).toBe(false);
  });

  it("⭐ empresa indicando a si mesma é recusada", async () => {
    const { client } = banco({ indicador: INDICADOR, alvo: { id: EMPRESA, settings: {} } });
    expect(await atribuirIndicacao(client, { codigo: "IND0B7C1F2E11", organizacaoId: EMPRESA })).toEqual({
      ok: false,
      motivo: "auto_indicacao",
    });
  });

  it("código inválido, empresa inexistente e falha de leitura/escrita têm motivo próprio", async () => {
    expect(await atribuirIndicacao(banco({}).client, { codigo: "lixo", organizacaoId: OUTRA })).toEqual({
      ok: false,
      motivo: "codigo_invalido",
    });
    expect(await atribuirIndicacao(banco({ indicador: null }).client, { codigo: "IND0B7C1F2E11", organizacaoId: OUTRA })).toEqual({
      ok: false,
      motivo: "indicador_inexistente",
    });
    expect(await atribuirIndicacao(banco({ erroDeLeitura: true }).client, { codigo: "IND0B7C1F2E11", organizacaoId: OUTRA })).toEqual({
      ok: false,
      motivo: "falha_de_leitura",
    });
    expect(
      await atribuirIndicacao(banco({ indicador: INDICADOR, alvo: { id: OUTRA, settings: {} }, erroDeEscrita: true }).client, {
        codigo: "IND0B7C1F2E11",
        organizacaoId: OUTRA,
      }),
    ).toEqual({ ok: false, motivo: "falha_de_escrita" });
  });

  it("empresa ativa é o único indicador que vale: suspensa ou arquivada recusa", async () => {
    expect(
      await atribuirIndicacao(banco({ indicador: { ...INDICADOR, status: "suspended" } }).client, {
        codigo: "IND0B7C1F2E11",
        organizacaoId: OUTRA,
      }),
    ).toEqual({ ok: false, motivo: "indicador_inexistente" });
  });
});

const assinatura = (p: Partial<AssinaturaIndicada>): AssinaturaIndicada => ({
  organizacaoId: OUTRA,
  organizacaoNome: "Indicada",
  estado: "ativa",
  periodoPagoDesde: "2026-11-01T00:00:00.000Z",
  plano: "Mensal",
  precoCents: 4990,
  moeda: "BRL",
  ...p,
});

describe("comissão — só assinatura paga gera valor a receber", () => {
  it("⭐ 20% de R$ 49,90 são R$ 9,98 (arredonda no centavo)", () => {
    expect(comissaoCents(4990)).toBe(998);
    expect(comissaoCents(5000)).toBe(1000);
    expect(comissaoCents(1)).toBe(0);
  });

  it("⭐ bps 0 é comissão de 0% (não cai no padrão de 20%)", () => {
    expect(comissaoCents(5000, 0)).toBe(0);
    expect(linhasDaComissao([assinatura({})], 0)[0]?.comissaoCents).toBe(0);
  });

  it("⭐ teste grátis, atraso, cancelada e 'paga' sem data de pagamento não contam", () => {
    const linhas = linhasDaComissao([
      assinatura({}),
      assinatura({ estado: "trial", periodoPagoDesde: null }),
      assinatura({ estado: "em_atraso" }),
      assinatura({ estado: "cancelada" }),
      assinatura({ estado: "ativa", periodoPagoDesde: null }),
    ]);
    expect(linhas.map((l) => l.paga)).toEqual([true, false, false, false, false]);
    expect(linhas[0]?.comissaoCents).toBe(998);
    expect(linhas.slice(1).every((l) => l.comissaoCents === 0)).toBe(true);
  });

  it("⭐ o resumo soma por moeda — dólar não se mistura com real", () => {
    const resumo = resumoDaComissao(
      linhasDaComissao([
        assinatura({}),
        assinatura({ organizacaoId: "aaaaaaaa-1111-4111-8111-111111111111", precoCents: 9970 }),
        assinatura({ organizacaoId: "bbbbbbbb-1111-4111-8111-111111111111", precoCents: 1900, moeda: "USD" }),
        assinatura({ organizacaoId: "cccccccc-1111-4111-8111-111111111111", estado: "trial", periodoPagoDesde: null }),
      ]),
    );
    expect(resumo).toEqual([
      { moeda: "BRL", assinaturasPagas: 2, baseCents: 14960, comissaoCents: 2992 },
      { moeda: "USD", assinaturasPagas: 1, baseCents: 1900, comissaoCents: 380 },
    ]);
  });

  it("sem ninguém indicado, nenhum resumo (nada a receber é lista vazia)", () => {
    expect(resumoDaComissao([])).toEqual([]);
  });
});

/**
 * "A pagar neste mês" e o repasse são por mês (`competencia`). O preço do plano
 * anual é o do ano: sem dividir, os R$ 240,00 de um plano de R$ 1.200,00 eram
 * devidos doze vezes. Os valores esperados foram calculados à mão.
 */
describe("plano anual — a comissão do ano dividida por doze meses", () => {
  it("⭐ R$ 1.200,00 por ano a 20% rendem R$ 20,00 por mês, e R$ 240,00 em doze meses", () => {
    const [linha] = linhasDaComissao([assinatura({ precoCents: 120_000, intervalo: "ano" })]);
    expect(linha?.comissaoCents).toBe(2_000);
    expect(linha!.comissaoCents * 12).toBe(24_000);
  });

  it("⭐ plano mensal do mesmo preço segue inteiro, com o intervalo lido ou ausente", () => {
    const linhas = linhasDaComissao([
      assinatura({ precoCents: 120_000, intervalo: "mes" }),
      assinatura({ precoCents: 120_000 }),
    ]);
    expect(linhas.map((l) => l.comissaoCents)).toEqual([24_000, 24_000]);
  });

  it("⭐ arredonda para o centavo mais próximo, uma vez só", () => {
    const mensal = (precoCents: number, bps?: number) =>
      linhasDaComissao([assinatura({ precoCents, intervalo: "ano" })], bps)[0]?.comissaoCents;
    expect(mensal(49_900)).toBe(832); // 9.980 / 12 = 831,67 → no ano, 4 centavos a mais
    expect(mensal(50_000)).toBe(833); // 10.000 / 12 = 833,33 → no ano, 4 centavos a menos
    expect(mensal(556, 100)).toBe(0); // 5,56 / 12 = 0,46; arredondar o ano antes (6 / 12) daria 1
  });

  it("doze parcelas ficam a no máximo 6 centavos da comissão do ano", () => {
    for (let preco = 500; preco <= 200_000; preco += 37) {
      for (const bps of [100, 1_500, 2_000, 3_300, 10_000]) {
        const mes = linhasDaComissao([assinatura({ precoCents: preco, intervalo: "ano" })], bps)[0]!.comissaoCents;
        const ano = linhasDaComissao([assinatura({ precoCents: preco, intervalo: "mes" })], bps)[0]!.comissaoCents;
        expect(Math.abs(mes * 12 - ano), `preço ${preco}, bps ${bps}`).toBeLessThanOrEqual(6);
      }
    }
  });

  it("⭐ intervalo que o sistema não conhece não rende valor inventado", () => {
    const [linha] = linhasDaComissao([assinatura({ precoCents: 120_000, intervalo: "trimestre" })]);
    expect(linha).toMatchObject({ paga: true, comissaoCents: 0 });
  });

  it("anual que não está pago continua em zero", () => {
    const linhas = linhasDaComissao([
      assinatura({ precoCents: 120_000, intervalo: "ano", estado: "em_atraso" }),
      assinatura({ precoCents: 120_000, intervalo: "ano", estado: "cancelada" }),
      assinatura({ precoCents: 120_000, intervalo: "ano", periodoPagoDesde: null }),
    ]);
    expect(linhas.map((l) => l.comissaoCents)).toEqual([0, 0, 0]);
  });

  it("⭐ o resumo junta mensal e anual na mesma moeda, e o dólar anual fica à parte", () => {
    const resumo = resumoDaComissao(
      linhasDaComissao([
        assinatura({}),
        assinatura({ precoCents: 120_000, intervalo: "ano" }),
        assinatura({ precoCents: 60_000, moeda: "USD", intervalo: "ano" }),
      ]),
    );
    expect(resumo.map((r) => [r.moeda, r.comissaoCents])).toEqual([
      ["BRL", 2_998], // 998 + 2.000
      ["USD", 1_000],
    ]);
  });

  it("⭐ o repasse já marcado fica com o valor gravado; só o 'a pagar' muda", () => {
    const pago: RepasseDaIndicacao = {
      id: "r-1",
      indicadorOrganizationId: EMPRESA,
      indicadoraNome: "Indicadora",
      competencia: "2026-11",
      valorCents: 24_000,
      moeda: "BRL",
      pagoEm: "2026-12-05",
      marcadoPor: null,
      estornadoEm: null,
      estornadoPor: null,
      createdAt: "2026-12-05T10:00:00Z",
    };
    const semDono = { id: null, email: null };
    const [comissao] = linhasDaComissao([assinatura({ precoCents: 120_000, intervalo: "ano" })]);
    const [grupo] = agruparPorIndicadora(
      [
        {
          codigo: "IND0B7C1F2E11",
          em: "2026-11-01T00:00:00.000Z",
          indicadora: { id: EMPRESA, nome: "Indicadora", dono: semDono },
          indicada: { id: OUTRA, nome: "Indicada", dono: semDono },
          comissao: comissao!,
        },
      ],
      [pago],
    );
    expect(grupo?.aPagar[0]?.comissaoCents).toBe(2_000);
    expect(grupo?.repasses).toEqual([pago]);
    expect(grupo?.totalPago).toEqual([{ moeda: "BRL", valorCents: 24_000 }]);
  });

  // O dublê devolve só as colunas pedidas no `select`: esquecer `intervalo` lá
  // faria o anual voltar a render o ano inteiro, sem erro nenhum.
  const clienteQueSoDevolveOPedido = () => {
    let colunas = "";
    let pagina = 0;
    const plano: Record<string, unknown> = { nome: "Anual", preco_cents: 120_000, moeda: "BRL", intervalo: "ano" };
    const q = {
      select: (c: string) => {
        colunas = c;
        return q;
      },
      eq: () => q,
      not: () => q,
      or: () => q,
      order: () => q,
      in: async () => ({ data: [{ id: EMPRESA, display_name: "Indicadora", created_by: null }], error: null }),
      limit: async () => {
        if (pagina++ > 0) return { data: [], error: null };
        const pedidas = /cobranca_planos![^(]+\(([^)]*)\)/.exec(colunas)![1]!.split(",").map((c) => c.trim());
        return {
          data: [
            {
              id: OUTRA,
              created_at: "2026-12-01T00:00:00.000Z",
              display_name: "Indicada",
              created_by: null,
              settings: { indicacao: { codigo: "IND0B7C1F2E11", indicador_organization_id: EMPRESA, em: "2026-12-01T00:00:00.000Z" } },
              cobranca_assinaturas: {
                estado: "ativa",
                periodo_pago_desde: "2026-12-02T00:00:00.000Z",
                cobranca_planos: Object.fromEntries(pedidas.map((c) => [c, plano[c]])),
              },
            },
          ],
          error: null,
        };
      },
    };
    return { from: () => q } as never;
  };

  it("⭐ as duas telas leem o intervalo do plano no banco", async () => {
    const daIndicadora = await relatorioDoIndicador(clienteQueSoDevolveOPedido(), EMPRESA);
    expect(daIndicadora?.resumo[0]?.comissaoCents).toBe(2_000);

    const daRevenda = await relatorioDasIndicacoes(clienteQueSoDevolveOPedido());
    expect(daRevenda?.[0]?.comissao?.comissaoCents).toBe(2_000);
  });
});

describe("relatorioDoIndicador — o 'a receber' de quem indicou", () => {
  it("⭐ lê as empresas atribuídas com a assinatura e o plano, e devolve linhas + resumo", async () => {
    const registros: { tabela: string; filtros: Array<[string, unknown]> }[] = [];
    // #6458: a leitura PAGINA por keyset — a 1ª chamada serve a lista, as
    // seguintes (cursor `.or`) voltam vazias. O contador de páginas mora fora
    // de `from()` porque cada página abre a consulta de novo.
    let pagina = 0;
    const client = {
      from(tabela: string) {
        const registro = { tabela, filtros: [] as Array<[string, unknown]> };
        registros.push(registro);
        const q = {
          select: () => q,
          eq: (coluna: string, valor: unknown) => {
            registro.filtros.push([coluna, valor]);
            return q;
          },
          or: () => q,
          order: () => q,
          limit: async () =>
            pagina++ === 0
              ? {
                  data: [
                    {
                      id: OUTRA,
                      display_name: "Empresa Indicada",
                      cobranca_assinaturas: [
                        {
                          estado: "ativa",
                          periodo_pago_desde: "2026-11-01T00:00:00.000Z",
                          cobranca_planos: { nome: "Mensal", preco_cents: 4990, moeda: "BRL" },
                        },
                      ],
                    },
                    { id: "aaaaaaaa-1111-4111-8111-111111111111", display_name: "Sem assinatura", cobranca_assinaturas: [] },
                  ],
                  error: null,
                }
              : { data: [], error: null },
          maybeSingle: async () => ({ data: { id: EMPRESA }, error: null }),
        };
        return q;
      },
    } as never;

    const relatorio = await relatorioDoIndicador(client, EMPRESA);
    expect(relatorio?.linhas).toHaveLength(1);
    expect(relatorio?.linhas[0]).toMatchObject({ organizacaoId: OUTRA, organizacaoNome: "Empresa Indicada", plano: "Mensal", comissaoCents: 998 });
    expect(relatorio?.resumo).toEqual([{ moeda: "BRL", assinaturasPagas: 1, baseCents: 4990, comissaoCents: 998 }]);
    // O filtro é o marcador gravado no cadastro — não há tabela de indicações.
    expect(registros[0]?.filtros).toContainEqual(["settings->indicacao->>indicador_organization_id", EMPRESA]);
  });

  it("leitura que falha devolve null: a tela não mostra comissão inventada", async () => {
    const client = {
      from() {
        const q = {
          select: () => q,
          eq: () => q,
          order: () => q,
          limit: async () => ({ data: null, error: { code: "57014" } }),
          maybeSingle: async () => ({ data: { id: EMPRESA }, error: null }),
        };
        return q;
      },
    } as never;
    expect(await relatorioDoIndicador(client, EMPRESA)).toBeNull();
  });

  it("⭐ a assinatura chega como OBJETO (embed 1-para-1 do PostgREST) e o dono de ninguém é lido", async () => {
    let leuDono = false;
    // #6458: página única — as chamadas seguintes (cursor) voltam vazias.
    let pagina = 0;
    const client = {
      auth: {
        admin: {
          getUserById: async () => {
            leuDono = true;
            return { data: { user: { email: "x@exemplo.test" } }, error: null };
          },
        },
      },
      from() {
        const q = {
          select: () => q,
          eq: () => q,
          or: () => q,
          order: () => q,
          limit: async () =>
            pagina++ === 0
              ? {
                  data: [
                    {
                      id: OUTRA,
                      display_name: "Empresa Indicada",
                      cobranca_assinaturas: {
                        estado: "ativa",
                        periodo_pago_desde: "2026-11-01T00:00:00.000Z",
                        cobranca_planos: { nome: "Mensal", preco_cents: 4990, moeda: "BRL" },
                      },
                    },
                    { id: "aaaaaaaa-1111-4111-8111-111111111111", display_name: "Sem assinatura", cobranca_assinaturas: null },
                  ],
                  error: null,
                }
              : { data: [], error: null },
        };
        return q;
      },
    } as never;

    const relatorio = await relatorioDoIndicador(client, EMPRESA);
    expect(relatorio?.indicadas).toEqual([
      { id: OUTRA, nome: "Empresa Indicada" },
      { id: "aaaaaaaa-1111-4111-8111-111111111111", nome: "Sem assinatura" },
    ]);
    expect(relatorio?.linhas).toHaveLength(1);
    expect(relatorio?.linhas[0]).toMatchObject({ organizacaoId: OUTRA, paga: true, comissaoCents: 998 });
    expect(leuDono).toBe(false);
  });
});

describe("relatorioDasIndicacoes — a aba de quem revende", () => {
  it("⭐ cada indicação traz os donos, se a assinatura está paga e a comissão a pagar", async () => {
    const PAGA = "bbbbbbbb-2222-4222-8222-222222222222";
    const EM_TESTE = "cccccccc-3333-4333-8333-333333333333";
    const marcador = { indicacao: { codigo: "IND0B7C1F2E11", indicador_organization_id: EMPRESA, em: "2026-12-01T00:00:00.000Z" } };
    // #6458: página única — as chamadas seguintes (cursor) voltam vazias.
    let pagina = 0;
    const client = {
      auth: { admin: { getUserById: async (id: string) => ({ data: { user: { email: `${id}@exemplo.test` } }, error: null }) } },
      from() {
        const q = {
          select: () => q,
          not: () => q,
          or: () => q,
          order: () => q,
          limit: async () =>
            pagina++ === 0
              ? {
                  data: [
                    {
                      id: PAGA,
                      display_name: "Paga",
                      created_by: "dono-paga",
                      settings: marcador,
                      cobranca_assinaturas: {
                        estado: "ativa",
                        periodo_pago_desde: "2026-12-02T00:00:00.000Z",
                        cobranca_planos: { nome: "Mensal", preco_cents: 4990, moeda: "BRL" },
                      },
                    },
                    {
                      id: EM_TESTE,
                      display_name: "Em teste",
                      created_by: "dono-teste",
                      settings: marcador,
                      cobranca_assinaturas: { estado: "trial", periodo_pago_desde: null, cobranca_planos: { nome: "Mensal", preco_cents: 4990, moeda: "BRL" } },
                    },
                    { id: "dddddddd-4444-4444-8444-444444444444", display_name: "Sem assinatura", created_by: null, settings: marcador, cobranca_assinaturas: null },
                  ],
                  error: null,
                }
              : { data: [], error: null },
          in: async () => ({ data: [{ id: EMPRESA, display_name: "Empresa Indicadora", created_by: "dono-indicadora" }], error: null }),
        };
        return q;
      },
    } as never;

    const lista = await relatorioDasIndicacoes(client);
    // A ordem de apresentação (`display_name`) é recomposta em memória — a
    // leitura por keyset ordena por (`created_at`, `id`), não por nome.
    expect(lista?.map((l) => [l.indicada.nome, l.comissao?.paga ?? null, l.comissao?.comissaoCents ?? null])).toEqual([
      ["Em teste", false, 0],
      ["Paga", true, 998],
      ["Sem assinatura", null, null],
    ]);
    expect(lista?.[0]?.indicadora.dono.email).toBe("dono-indicadora@exemplo.test");
    expect(lista?.[0]?.indicadoraExcluida).toBe(false);
    expect(lista?.[0]?.indicada.dono.email).toBe("dono-teste@exemplo.test");
  });
});

/**
 * A leitura de `organizations` dos dois relatórios não tem outro corte por
 * onde fatiar: pagina por keyset em (`created_at`, `id`) até a página VAZIA
 * (#6458) — o `max_rows` do kit Supabase corta QUALQUER resposta, então um
 * `.limit` fixo do client servia a lista pela metade em silêncio. O que se
 * prova aqui é a mecânica (páginas, cursor, laço); os filtros de negócio são
 * trabalho do Postgres.
 */
describe("paginação por keyset — a leitura não corta no teto da resposta (#6458)", () => {
  function clientePaginado(paginas: Array<Array<Record<string, unknown>>>) {
    const cursores: string[] = [];
    let leituras = 0;
    const client = {
      from() {
        const q = {
          select: () => q,
          eq: () => q,
          not: () => q,
          order: () => q,
          or: (filtro: string) => {
            cursores.push(filtro);
            return q;
          },
          limit: async () => {
            leituras += 1;
            return { data: paginas.shift() ?? [], error: null };
          },
        };
        return q;
      },
    } as never;
    return { client, leiturasLidas: () => leituras, cursores };
  }

  it("lê página após página até a VAZIA — a página curta não prova o fim", async () => {
    const linha = (id: string, created_at: string, display_name: string) => ({
      id,
      created_at,
      display_name,
    });
    const { client, leiturasLidas } = clientePaginado([
      [
        linha("b-2", "2026-12-02T00:00:00.000Z", "Zeta"),
        linha("a-1", "2026-12-01T00:00:00.000Z", "Alfa"),
      ],
      [linha("c-3", "2026-12-03T00:00:00.000Z", "Média")],
      [],
    ]);

    const relatorio = await relatorioDoIndicador(client, EMPRESA);

    expect(leiturasLidas()).toBe(3);
    // A ordem de apresentação (`display_name`) é recomposta em memória, não é
    // a ordem das páginas.
    expect(relatorio?.indicadas).toEqual([
      { id: "a-1", nome: "Alfa" },
      { id: "c-3", nome: "Média" },
      { id: "b-2", nome: "Zeta" },
    ]);
  });

  it("emite o cursor do keyset (`created_at`, `id`) da última linha LIDA", async () => {
    const { client, cursores } = clientePaginado([
      [{ id: "b-2", created_at: "2026-12-02T00:00:00.000Z", display_name: "Zeta" }],
      [],
    ]);

    await relatorioDoIndicador(client, EMPRESA);

    expect(cursores).toEqual([
      "created_at.gt.2026-12-02T00:00:00.000Z,and(created_at.eq.2026-12-02T00:00:00.000Z,id.gt.b-2)",
    ]);
  });

  it("página que não avança devolve null: lista em laço é pior que lista vazia", async () => {
    const repetida = { id: "b-2", created_at: "2026-12-02T00:00:00.000Z", display_name: "Zeta" };
    const indicador = clientePaginado([[repetida], [{ ...repetida }], []]);
    expect(await relatorioDoIndicador(indicador.client, EMPRESA)).toBeNull();

    // A aba de quem revende lê SEM indicador (`not`) — mesma falha fechada.
    const revenda = clientePaginado([[repetida], [{ ...repetida }], []]);
    expect(await relatorioDasIndicacoes(revenda.client)).toBeNull();
  });
});

/**
 * O embed do plano dentro da assinatura. `cobranca_assinaturas` tem mais de uma
 * FK para `cobranca_planos`, e o PostgREST recusa o embed sem dica (HTTP 300,
 * PGRST201) — medido na prova pela tela do #5771: os dois relatórios voltavam
 * `null` sempre. Os dublês acima aceitam qualquer `select`, então não pegavam.
 *
 * Limite: isto NÃO roda PostgREST. As FKs saem do `baseline.sql` e o dublê
 * imita só a regra do PGRST201 (mais de uma FK entre as duas tabelas e embed
 * sem `!dica`). O que prova o caminho real é a tela.
 */
describe("embed do plano — desambiguado pela FK do plano vigente", () => {
  const baseline = readFileSync(join(process.cwd(), "supabase", "baseline.sql"), "utf8");
  const colunasComFk = [
    ...baseline.matchAll(/(\w+) uuid (?:not null )?references public\.cobranca_planos\(id\)/g),
  ].map((m) => m[1]);

  function clienteQueImitaOPostgrest(selects: string[]) {
    return {
      auth: { admin: { getUserById: async () => ({ data: { user: null }, error: null }) } },
      from() {
        let colunas = "";
        const q = {
          select: (c: string) => {
            colunas = c;
            selects.push(c);
            return q;
          },
          eq: () => q,
          not: () => q,
          order: () => q,
          limit: async () =>
            colunasComFk.length > 1 && /(^|[^!\w])cobranca_planos\(/.test(colunas)
              ? { data: null, error: { code: "PGRST201" } }
              : { data: [], error: null },
        };
        return q;
      },
    } as never;
  }

  it("o baseline tem mais de uma FK da assinatura para o plano, e plano_id é uma delas", () => {
    expect(colunasComFk.length).toBeGreaterThan(1);
    expect(colunasComFk).toContain("plano_id");
  });

  it.each([
    ["relatorioDoIndicador", (c: never) => relatorioDoIndicador(c, EMPRESA)],
    ["relatorioDasIndicacoes", (c: never) => relatorioDasIndicacoes(c)],
  ] as const)("⭐ %s lê o plano pela FK de plano_id e não volta null", async (_nome, chamar) => {
    const selects: string[] = [];
    expect(await chamar(clienteQueImitaOPostgrest(selects))).not.toBeNull();
    expect(selects[0]).toContain("cobranca_planos!cobranca_assinaturas_plano_id_fkey(");
  });
});

/**
 * #6442, saída 1 — o percentual da INSTALAÇÃO vira `bps` e chega às duas
 * leituras por argumento (as duas já aceitavam outro percentual; agora alguém
 * passa). Preço de R$ 50,00: 15% = R$ 7,50 (750 cents), diferente dos 20% do
 * padrão (1000 cents).
 */
describe("percentual da instalação chega às duas leituras pelo bps", () => {
  const ASSINATURA_PAGA = {
    estado: "ativa",
    periodo_pago_desde: "2026-11-01T00:00:00.000Z",
    cobranca_planos: { nome: "Mensal", preco_cents: 5000, moeda: "BRL" },
  };

  it("⭐ relatorioDoIndicador repassa o bps recebido (15% em vez do padrão de 20%)", async () => {
    let pagina = 0;
    const client = {
      from() {
        const q = {
          select: () => q,
          eq: () => q,
          not: () => q,
          or: () => q,
          order: () => q,
          limit: async () =>
            pagina++ === 0
              ? {
                  data: [{ id: OUTRA, display_name: "Empresa Indicada", cobranca_assinaturas: ASSINATURA_PAGA }],
                  error: null,
                }
              : { data: [], error: null },
        };
        return q;
      },
    } as never;

    const relatorio = await relatorioDoIndicador(client, EMPRESA, { bps: 1500 });
    expect(relatorio?.linhas[0]?.comissaoCents).toBe(750);
    expect(relatorio?.linhas[0]?.comissaoCents).not.toBe(1000);
    expect(relatorio?.resumo[0]?.comissaoCents).toBe(750);
  });

  it("⭐ relatorioDasIndicacoes repassa o bps recebido (15% em vez do padrão de 20%)", async () => {
    const PAGA = "bbbbbbbb-2222-4222-8222-222222222222";
    const marcador = {
      indicacao: {
        codigo: "IND0B7C1F2E11",
        indicador_organization_id: EMPRESA,
        em: "2026-12-01T00:00:00.000Z",
      },
    };
    let pagina = 0;
    const client = {
      auth: {
        admin: {
          getUserById: async (id: string) => ({ data: { user: { email: `${id}@exemplo.test` } }, error: null }),
        },
      },
      from() {
        const q = {
          select: () => q,
          eq: () => q,
          not: () => q,
          or: () => q,
          order: () => q,
          limit: async () =>
            pagina++ === 0
              ? {
                  data: [
                    {
                      id: PAGA,
                      display_name: "Paga",
                      created_by: "dono-paga",
                      settings: marcador,
                      cobranca_assinaturas: ASSINATURA_PAGA,
                    },
                  ],
                  error: null,
                }
              : { data: [], error: null },
          in: async () => ({
            data: [{ id: EMPRESA, display_name: "Empresa Indicadora", created_by: "dono-indicadora" }],
            error: null,
          }),
        };
        return q;
      },
    } as never;

    const lista = await relatorioDasIndicacoes(client, { bps: 1500 });
    expect(lista?.[0]?.comissao?.comissaoCents).toBe(750);
    expect(lista?.[0]?.comissao?.comissaoCents).not.toBe(1000);
  });
});
