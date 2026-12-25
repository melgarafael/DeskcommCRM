import { describe, expect, it } from "vitest";

import {
  agruparPorIndicadora,
  competenciaDe,
  diaNoFuso,
  estornarRepasse,
  listarRepasses,
  registrarRepasse,
  totalPagoPorMoeda,
  type IndicacaoDaLista,
  type RepasseDaIndicacao,
} from "@/lib/cobranca/indicacao";
import { argumentos, bancoFalso, filtros, operacao } from "@/tests/helpers/banco-falso-da-cobranca";

const EMPRESA = "0b7c1f2e-1111-4a2b-9c3d-4e5f60718293";
const OUTRA = "9f8e7d6c-2222-4b3c-8d4e-5f6071829304";
const INDICADA = "bbbbbbbb-2222-4222-8222-222222222222";
const ATOR = "aaaaaaaa-0000-4000-8000-000000000001";
const REPASSE_ID = "cccccccc-3333-4333-8333-333333333333";

function linhaRepasse(over: Record<string, unknown> = {}) {
  return {
    id: REPASSE_ID,
    organization_id: EMPRESA,
    indicadora_nome: "Indicadora",
    competencia: "2026-12",
    valor_cents: 998,
    moeda: "BRL",
    pago_em: "2026-12-10",
    marcado_por: ATOR,
    estornado_em: null,
    estornado_por: null,
    created_at: "2026-12-10T12:00:00.000Z",
    ...over,
  };
}

function repasse(over: Partial<RepasseDaIndicacao> = {}): RepasseDaIndicacao {
  return {
    id: "r-0",
    indicadorOrganizationId: EMPRESA,
    indicadoraNome: "Indicadora",
    competencia: "2026-12",
    valorCents: 998,
    moeda: "BRL",
    pagoEm: "2026-12-10",
    marcadoPor: ATOR,
    estornadoEm: null,
    estornadoPor: null,
    createdAt: "2026-12-10T10:00:00Z",
    ...over,
  };
}

describe("competência e dia civil — a régua é o fuso da empresa", () => {
  it("⭐ 2027-01-01 02:00 UTC ainda é dezembro em São Paulo", () => {
    const instante = new Date("2027-01-01T02:00:00.000Z");
    expect(competenciaDe(instante)).toBe("2026-12");
    expect(diaNoFuso(instante)).toBe("2026-12-31");
  });

  it("respeita outro fuso quando informado", () => {
    const instante = new Date("2027-01-01T02:00:00.000Z");
    expect(competenciaDe(instante, "UTC")).toBe("2027-01");
    expect(diaNoFuso(instante, "UTC")).toBe("2027-01-01");
  });
});

describe("agruparPorIndicadora — 'a pagar neste mês' separado do 'já pago'", () => {
  const indicadora = { id: EMPRESA, nome: "Indicadora", dono: { id: "dono-1", email: "ind@exemplo.test" } };
  const outraIndicadora = { id: OUTRA, nome: "Outra Indicadora", dono: { id: "dono-2", email: null } };
  const comissao = (over: Partial<NonNullable<IndicacaoDaLista["comissao"]>> = {}) => ({
    organizacaoId: INDICADA,
    organizacaoNome: "Indicada",
    estado: "ativa",
    periodoPagoDesde: "2026-12-01T00:00:00.000Z",
    plano: "Mensal",
    precoCents: 4990,
    moeda: "BRL",
    paga: true,
    comissaoCents: 998,
    ...over,
  });
  const indicacoes: IndicacaoDaLista[] = [
    {
      codigo: "IND0B7C1F2E11",
      em: "2026-12-01T00:00:00.000Z",
      indicadora,
      indicada: { id: INDICADA, nome: "Indicada", dono: { id: "dono-3", email: "i@exemplo.test" } },
      comissao: comissao(),
    },
    {
      codigo: "IND0B7C1F2E11",
      em: "2026-12-02T00:00:00.000Z",
      indicadora,
      indicada: { id: "dddddddd-4444-4444-8444-444444444444", nome: "Em teste", dono: { id: null, email: null } },
      comissao: comissao({ organizacaoId: "dddddddd-4444-4444-8444-444444444444", estado: "trial", periodoPagoDesde: null, paga: false, comissaoCents: 0 }),
    },
    {
      codigo: "IND9F8E7D6C22",
      em: "2026-12-03T00:00:00.000Z",
      indicadora: outraIndicadora,
      indicada: { id: "eeeeeeee-5555-4555-8555-555555555555", nome: "Outra", dono: { id: null, email: null } },
      comissao: null,
    },
  ];
  const repasses: RepasseDaIndicacao[] = [
    repasse({ id: "r-1", competencia: "2026-11", pagoEm: "2026-12-05", createdAt: "2026-12-05T10:00:00Z" }),
    repasse({ id: "r-2", competencia: "2026-12", pagoEm: "2027-01-02", createdAt: "2027-01-02T10:00:00Z" }),
    repasse({ id: "r-3", competencia: "2026-10", valorCents: 500, moeda: "USD", pagoEm: "2026-11-05", createdAt: "2026-11-05T10:00:00Z" }),
    repasse({ id: "r-4", indicadorOrganizationId: OUTRA, competencia: "2026-12", valorCents: 100, pagoEm: "2026-12-20", createdAt: "2026-12-20T10:00:00Z" }),
  ];

  it("⭐ a indicadora leva o a receber das pagas e só os repasses dela; a outra, os dela", () => {
    const grupos = agruparPorIndicadora(indicacoes, repasses);
    expect(grupos).toHaveLength(2);
    const [primeira, segunda] = grupos;
    expect(primeira!.indicadora.id).toBe(EMPRESA);
    expect(primeira!.indicadoraCadastrada).toBe(true);
    expect(primeira!.linhas).toHaveLength(2);
    expect(primeira!.aPagar).toEqual([{ moeda: "BRL", assinaturasPagas: 1, baseCents: 4990, comissaoCents: 998 }]);
    expect(primeira!.repasses.map((r) => r.id)).toEqual(["r-2", "r-1", "r-3"]);
    expect(primeira!.totalPago).toEqual([
      { moeda: "BRL", valorCents: 1996 },
      { moeda: "USD", valorCents: 500 },
    ]);
    expect(segunda!.indicadora.id).toBe(OUTRA);
    expect(segunda!.aPagar).toEqual([]);
    expect(segunda!.repasses.map((r) => r.id)).toEqual(["r-4"]);
    expect(segunda!.totalPago).toEqual([{ moeda: "BRL", valorCents: 100 }]);
  });

  it("⭐ o repasse de empresa excluída (organization_id null) continua num grupo próprio pelo nome guardado", () => {
    const grupos = agruparPorIndicadora(indicacoes, [
      ...repasses,
      repasse({
        id: "r-5",
        indicadorOrganizationId: null,
        indicadoraNome: "Empresa Excluída",
        competencia: "2026-11",
        valorCents: 399,
      }),
    ]);
    expect(grupos).toHaveLength(3);
    const orfao = grupos.find((g) => g.indicadora.nome === "Empresa Excluída");
    expect(orfao).toMatchObject({
      indicadora: { id: "", nome: "Empresa Excluída", dono: { id: null, email: null } },
      linhas: [],
      aPagar: [],
      indicadoraCadastrada: false,
      totalPago: [{ moeda: "BRL", valorCents: 399 }],
    });
    expect(orfao!.repasses.map((r) => r.id)).toEqual(["r-5"]);
  });

  it("⭐ indicadora que ainda existe, com repasse e sem nenhuma indicação, não vira 'excluída'", () => {
    const grupos = agruparPorIndicadora([], repasses);
    expect(grupos.map((g) => [g.indicadora.id, g.indicadoraCadastrada])).toEqual([
      [EMPRESA, true],
      [OUTRA, true],
    ]);
  });

  it("⭐ a indicação de uma indicadora excluída não abre grupo a pagar", () => {
    const grupos = agruparPorIndicadora([{ ...indicacoes[0]!, indicadoraExcluida: true }], []);
    expect(grupos).toEqual([]);
  });

  it("totalPagoPorMoeda não soma moedas diferentes e ignora estorno", () => {
    expect(
      totalPagoPorMoeda([
        repasse({ id: "1", valorCents: 100, moeda: "USD" }),
        repasse({ id: "2", valorCents: 200, moeda: "USD" }),
        repasse({ id: "3", competencia: "2026-11", valorCents: 300, moeda: "BRL" }),
        repasse({ id: "4", competencia: "2026-11", valorCents: 400, moeda: "BRL", estornadoEm: "2026-12-20T10:00:00Z", estornadoPor: ATOR }),
      ]),
    ).toEqual([
      { moeda: "BRL", valorCents: 300 },
      { moeda: "USD", valorCents: 300 },
    ]);
  });
});

describe("registrarRepasse — a chave única parcial (indicadora, competência, moeda) é a idempotência", () => {
  const pedido = {
    indicadorOrganizationId: EMPRESA,
    competencia: "2026-12",
    valorCents: 998,
    moeda: "BRL",
    pagoEm: "2026-12-10",
    marcadoPor: ATOR,
  };

  it("⭐ grava a linha com o nome da indicadora e quem marcou, e devolve jaExistia=false", async () => {
    const banco = bancoFalso((c) => {
      if (c.tabela === "organizations" && c.passos.some((p) => p.metodo === "select")) {
        return { data: { id: EMPRESA, display_name: "Indicadora" } };
      }
      if (c.tabela === "indicacao_repasses") return { data: linhaRepasse() };
      return { data: null };
    });

    const r = await registrarRepasse(banco.cliente as never, pedido);

    expect(r).toEqual({
      ok: true,
      jaExistia: false,
      repasse: {
        id: REPASSE_ID,
        indicadorOrganizationId: EMPRESA,
        indicadoraNome: "Indicadora",
        competencia: "2026-12",
        valorCents: 998,
        moeda: "BRL",
        pagoEm: "2026-12-10",
        marcadoPor: ATOR,
        estornadoEm: null,
        estornadoPor: null,
        createdAt: "2026-12-10T12:00:00.000Z",
      },
    });
    const insert = banco.cadeias.find((c) => c.tabela === "indicacao_repasses" && operacao(c) === "insert");
    expect(argumentos(insert!, "insert")?.[0]).toEqual({
      organization_id: EMPRESA,
      indicadora_nome: "Indicadora",
      competencia: "2026-12",
      valor_cents: 998,
      moeda: "BRL",
      pago_em: "2026-12-10",
      marcado_por: ATOR,
    });
  });

  it("⭐ 23505 devolve a linha vigente do mesmo mês E MOEDA com jaExistia=true — sem reescrever valor nem data", async () => {
    const existente = linhaRepasse({ valor_cents: 900, pago_em: "2026-12-01" });
    const banco = bancoFalso((c) => {
      if (c.tabela === "organizations") return { data: { id: EMPRESA, display_name: "Indicadora" } };
      if (c.tabela === "indicacao_repasses" && operacao(c) === "insert") {
        return { error: { code: "23505", message: "duplicate key value violates unique constraint" } };
      }
      if (c.tabela === "indicacao_repasses") return { data: existente };
      return { data: null };
    });

    const r = await registrarRepasse(banco.cliente as never, { ...pedido, valorCents: 1200 });

    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.jaExistia).toBe(true);
    expect(r.repasse.valorCents).toBe(900);
    expect(r.repasse.pagoEm).toBe("2026-12-01");
    const leitura = banco.cadeias.find((c) => c.tabela === "indicacao_repasses" && operacao(c) === "select");
    expect(filtros(leitura!)).toEqual([
      ["eq", "organization_id", EMPRESA],
      ["eq", "competencia", "2026-12"],
      ["eq", "moeda", "BRL"],
      ["is", "estornado_em", null],
    ]);
  });

  it("⭐ 23505 em OUTRA moeda não devolve a linha em real: a moeda faz parte da chave", async () => {
    const vulgo = linhaRepasse({ moeda: "USD", valor_cents: 1500 });
    const banco = bancoFalso((c) => {
      if (c.tabela === "organizations") return { data: { id: EMPRESA, display_name: "Indicadora" } };
      if (c.tabela === "indicacao_repasses" && operacao(c) === "insert") {
        return { error: { code: "23505", message: "duplicate key value violates unique constraint" } };
      }
      if (c.tabela === "indicacao_repasses") return { data: vulgo };
      return { data: null };
    });

    const r = await registrarRepasse(banco.cliente as never, { ...pedido, moeda: "USD" });

    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.jaExistia).toBe(true);
    expect(r.repasse.moeda).toBe("USD");
    const leitura = banco.cadeias.find((c) => c.tabela === "indicacao_repasses" && operacao(c) === "select");
    expect(filtros(leitura!)).toContainEqual(["eq", "moeda", "USD"]);
  });

  it("indicadora inexistente não tenta gravar", async () => {
    const banco = bancoFalso((c) => (c.tabela === "organizations" ? { data: null } : { data: linhaRepasse() }));

    expect(await registrarRepasse(banco.cliente as never, pedido)).toEqual({
      ok: false,
      motivo: "indicador_inexistente",
    });
    expect(banco.cadeias.some((c) => c.tabela === "indicacao_repasses")).toBe(false);
  });

  it("falha de leitura da indicadora não grava", async () => {
    const banco = bancoFalso(() => ({ error: { code: "XX000", message: "boom" } }));
    expect(await registrarRepasse(banco.cliente as never, pedido)).toEqual({ ok: false, motivo: "falha_de_leitura" });
  });

  it("23505 sem a linha existente é falha de leitura, não sucesso inventado", async () => {
    const banco = bancoFalso((c) => {
      if (c.tabela === "organizations") return { data: { id: EMPRESA } };
      if (operacao(c) === "insert") return { error: { code: "23505", message: "duplicate" } };
      return { data: null };
    });
    expect(await registrarRepasse(banco.cliente as never, pedido)).toEqual({ ok: false, motivo: "falha_de_leitura" });
  });

  it("erro que não é 23505 devolve falha_de_escrita", async () => {
    const banco = bancoFalso((c) => {
      if (c.tabela === "organizations") return { data: { id: EMPRESA } };
      return { error: { code: "XX000", message: "boom" } };
    });
    expect(await registrarRepasse(banco.cliente as never, pedido)).toEqual({ ok: false, motivo: "falha_de_escrita" });
  });
});

describe("estornarRepasse — estorno auditado sem apagar a linha original", () => {
  it("⭐ grava estornado_em e estornado_por na linha vigente, filtrando por estornado_em is null", async () => {
    const banco = bancoFalso((c) => {
      if (c.tabela === "indicacao_repasses" && operacao(c) === "update") {
        return { data: linhaRepasse({ estornado_em: "2026-12-20T10:00:00.000Z", estornado_por: ATOR }) };
      }
      return { data: null };
    });

    const r = await estornarRepasse(banco.cliente as never, {
      id: REPASSE_ID,
      estornadoPor: ATOR,
      agora: new Date("2026-12-20T10:00:00.000Z"),
    });

    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.jaEstornado).toBe(false);
    expect(r.repasse.id).toBe(REPASSE_ID);
    expect(r.repasse.estornadoEm).toBe("2026-12-20T10:00:00.000Z");
    expect(r.repasse.estornadoPor).toBe(ATOR);

    const update = banco.cadeias.find((c) => c.tabela === "indicacao_repasses" && operacao(c) === "update");
    expect(argumentos(update!, "update")?.[0]).toEqual({
      estornado_em: "2026-12-20T10:00:00.000Z",
      estornado_por: ATOR,
    });
    expect(argumentos(update!, "eq")).toEqual(["id", REPASSE_ID]);
    expect(argumentos(update!, "is")).toEqual(["estornado_em", null]);
  });

  it("⭐ repetir o estorno de linha já estornada devolve jaEstornado=true sem reescrever", async () => {
    const existente = linhaRepasse({
      estornado_em: "2026-12-19T10:00:00.000Z",
      estornado_por: "outro-ator",
    });
    const banco = bancoFalso((c) => {
      if (c.tabela === "indicacao_repasses" && operacao(c) === "update") return { data: null };
      if (c.tabela === "indicacao_repasses") return { data: existente };
      return { data: null };
    });

    const r = await estornarRepasse(banco.cliente as never, { id: REPASSE_ID, estornadoPor: ATOR });

    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.jaEstornado).toBe(true);
    expect(r.repasse.estornadoEm).toBe("2026-12-19T10:00:00.000Z");
    expect(r.repasse.estornadoPor).toBe("outro-ator");
  });

  it("repasse inexistente devolve repasse_inexistente", async () => {
    const banco = bancoFalso(() => ({ data: null }));
    expect(await estornarRepasse(banco.cliente as never, { id: REPASSE_ID, estornadoPor: ATOR })).toEqual({
      ok: false,
      motivo: "repasse_inexistente",
    });
  });

  it("erro do banco no update devolve falha_de_escrita", async () => {
    const banco = bancoFalso(() => ({ error: { code: "XX000", message: "boom" } }));
    expect(await estornarRepasse(banco.cliente as never, { id: REPASSE_ID, estornadoPor: ATOR })).toEqual({
      ok: false,
      motivo: "falha_de_escrita",
    });
  });
});

describe("listarRepasses — keyset até a página vazia (#6458)", () => {
  it("⭐ lê a segunda página com o cursor e converte bigint em número", async () => {
    let paginas = 0;
    const banco = bancoFalso((c) => {
      if (c.tabela !== "indicacao_repasses") return { data: null };
      if (operacao(c) !== "select") return { data: null };
      paginas += 1;
      if (paginas === 1) {
        return {
          data: [
            linhaRepasse(),
            linhaRepasse({ id: "r-2", competencia: "2026-11", valor_cents: "1996", created_at: "2026-11-10T12:00:00.000Z" }),
          ],
        };
      }
      if (c.passos.some((p) => p.metodo === "or")) return { data: [] };
      return { data: [] };
    });

    const lista = await listarRepasses(banco.cliente as never);

    expect(lista?.map((r) => [r.id, r.valorCents, r.competencia])).toEqual([
      [REPASSE_ID, 998, "2026-12"],
      ["r-2", 1996, "2026-11"],
    ]);
    expect(paginas).toBe(2);
    expect(banco.cadeias.some((c) => c.passos.some((p) => p.metodo === "or"))).toBe(true);
  });

  it("erro de leitura devolve null", async () => {
    const banco = bancoFalso(() => ({ error: { code: "XX000", message: "boom" } }));
    expect(await listarRepasses(banco.cliente as never)).toBeNull();
  });
});
