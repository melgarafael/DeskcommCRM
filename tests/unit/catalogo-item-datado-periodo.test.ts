/**
 * #5149 — catálogo com itens datados: a leitura por período resolvida em código.
 *
 * Mede a função PURA `resolverPeriodoDoCatalogo` nos quatro períodos do pedido
 * (hoje, fim de semana, esta semana, mês) e no corte de meia-noite no fuso da
 * organização — o defeito exato que o modelo vinha cometendo conta a conta.
 */
import { describe, expect, it } from "vitest";

import {
  PERIODOS_DO_CATALOGO,
  resolverPeriodoDoCatalogo,
  rotuloDeItemDatado,
} from "@/lib/catalogo/periodo";

const SP = "America/Sao_Paulo";
/** Quarta-feira 16/12/2026, 12:00 em São Paulo (15:00 UTC). */
const AGORA = new Date("2026-12-16T15:00:00.000Z");

function periodo(
  entrada: Parameters<typeof resolverPeriodoDoCatalogo>[0],
  agora: Date = AGORA,
  fuso: string = SP,
) {
  const r = resolverPeriodoDoCatalogo(entrada, agora, fuso);
  if (!r.ok) throw new Error(`esperava período válido, veio ${r.motivo}: ${r.mensagem}`);
  return r;
}

describe("resolverPeriodoDoCatalogo — os quatro períodos no fuso da organização", () => {
  it("hoje — recorte do dia civil em São Paulo, não em UTC", () => {
    const r = periodo({ periodo: "hoje" });
    expect(r.inicio.toISOString()).toBe("2026-12-16T03:00:00.000Z");
    expect(r.fim.toISOString()).toBe("2026-12-17T03:00:00.000Z");
    expect(r.inicioCivil).toBe("2026-12-16");
    expect(r.fimCivil).toBe("2026-12-16");
    expect(r.rotulo).toBe("16/12");
  });

  it("fim_de_semana — de quarta, sábado 00:00 até segunda 00:00", () => {
    const r = periodo({ periodo: "fim_de_semana" });
    expect(r.inicio.toISOString()).toBe("2026-12-19T03:00:00.000Z");
    expect(r.fim.toISOString()).toBe("2026-12-21T03:00:00.000Z");
    expect(r.inicioCivil).toBe("2026-12-19");
    expect(r.fimCivil).toBe("2026-12-20");
    expect(r.rotulo).toBe("de 19/12 a 20/12");
  });

  it("fim_de_semana — no domingo ainda é o fim de semana corrente", () => {
    const domingo = new Date("2026-12-20T15:00:00.000Z");
    const r = periodo({ periodo: "fim_de_semana" }, domingo);
    expect(r.inicioCivil).toBe("2026-12-19");
    expect(r.fimCivil).toBe("2026-12-20");
  });

  it("esta_semana — segunda a domingo, segunda-feira 00:00 inclusive", () => {
    const r = periodo({ periodo: "esta_semana" });
    expect(r.inicio.toISOString()).toBe("2026-12-14T03:00:00.000Z");
    expect(r.fim.toISOString()).toBe("2026-12-21T03:00:00.000Z");
    expect(r.inicioCivil).toBe("2026-12-14");
    expect(r.fimCivil).toBe("2026-12-20");
    expect(r.rotulo).toBe("de 14/12 a 20/12");
  });

  it("este_mes — dia 1º 00:00 até o dia 1º do mês seguinte 00:00", () => {
    const r = periodo({ periodo: "este_mes" });
    expect(r.inicio.toISOString()).toBe("2026-12-01T03:00:00.000Z");
    expect(r.fim.toISOString()).toBe("2027-01-01T03:00:00.000Z");
    expect(r.inicioCivil).toBe("2026-12-01");
    expect(r.fimCivil).toBe("2026-12-31");
    expect(r.rotulo).toBe("de 01/12 a 31/12");
  });

  it("os outros períodos do vocabulário fechado fecham a conta certa", () => {
    expect(periodo({ periodo: "amanha" }).inicio.toISOString()).toBe("2026-12-17T03:00:00.000Z");
    expect(periodo({ periodo: "amanha" }).fim.toISOString()).toBe("2026-12-18T03:00:00.000Z");

    const proxima = periodo({ periodo: "proxima_semana" });
    expect(proxima.inicio.toISOString()).toBe("2026-12-21T03:00:00.000Z");
    expect(proxima.fim.toISOString()).toBe("2026-12-28T03:00:00.000Z");

    const proximoMes = periodo({ periodo: "proximo_mes" });
    expect(proximoMes.inicio.toISOString()).toBe("2027-01-01T03:00:00.000Z");
    expect(proximoMes.fim.toISOString()).toBe("2027-02-01T03:00:00.000Z");
    expect(proximoMes.rotulo).toBe("de 01/01 a 31/01");

    const proximos = periodo({ periodo: "proximos", dias: 7 });
    expect(proximos.inicioCivil).toBe("2026-12-16");
    expect(proximos.fimCivil).toBe("2026-12-22");
    expect(proximos.rotulo).toBe("de 16/12 a 22/12");

    const dia = periodo({ periodo: "data", dia: "2026-12-20" });
    expect(dia.inicio.toISOString()).toBe("2026-12-20T03:00:00.000Z");
    expect(dia.fim.toISOString()).toBe("2026-12-21T03:00:00.000Z");

    const intervalo = periodo({ periodo: "intervalo", de: "2026-12-24", ate: "2026-12-31" });
    expect(intervalo.inicio.toISOString()).toBe("2026-12-24T03:00:00.000Z");
    expect(intervalo.fim.toISOString()).toBe("2027-01-01T03:00:00.000Z");
    expect(intervalo.rotulo).toBe("de 24/12 a 31/12");
  });
});

describe("corte de meia-noite no fuso da organização", () => {
  it("23:30 de São Paulo ainda é hoje, embora em UTC já seja o dia seguinte", () => {
    // 2026-12-17T02:30Z = 2026-12-16 23:30 em São Paulo.
    const r = periodo({ periodo: "hoje" }, new Date("2026-12-17T02:30:00.000Z"));
    expect(r.inicioCivil).toBe("2026-12-16");
    expect(r.fimCivil).toBe("2026-12-16");
    expect(r.inicio.toISOString()).toBe("2026-12-16T03:00:00.000Z");
    expect(r.fim.toISOString()).toBe("2026-12-17T03:00:00.000Z");
  });

  it("00:00 em ponto de São Paulo já é o dia seguinte", () => {
    const r = periodo({ periodo: "hoje" }, new Date("2026-12-17T03:00:00.000Z"));
    expect(r.inicioCivil).toBe("2026-12-17");
    expect(r.fimCivil).toBe("2026-12-17");
  });

  it("o mesmo instante em Manaus (UTC-4) ainda é o dia 16", () => {
    // 2026-12-17T02:30Z = 22:30 de 16/12 em Manaus.
    const r = periodo({ periodo: "hoje" }, new Date("2026-12-17T02:30:00.000Z"), "America/Manaus");
    expect(r.inicioCivil).toBe("2026-12-16");
    expect(r.inicio.toISOString()).toBe("2026-12-16T04:00:00.000Z");
    expect(r.fim.toISOString()).toBe("2026-12-17T04:00:00.000Z");
  });

  it("a virada do mês é do fuso: 23:30 de 31/12 em São Paulo ainda é este_mes de dezembro", () => {
    const r = periodo({ periodo: "este_mes" }, new Date("2027-01-01T02:30:00.000Z"));
    expect(r.inicioCivil).toBe("2026-12-01");
    expect(r.fimCivil).toBe("2026-12-31");
  });
});

describe("entradas inválidas não viram janela plausível", () => {
  it("data que não existe no calendário é recusada", () => {
    const r = resolverPeriodoDoCatalogo({ periodo: "data", dia: "2026-02-30" }, AGORA, SP);
    expect(r).toMatchObject({ ok: false, motivo: "data_invalida" });
  });

  it("intervalo invertido ou sem pontas é recusado", () => {
    expect(
      resolverPeriodoDoCatalogo({ periodo: "intervalo", de: "2026-12-31", ate: "2026-12-01" }, AGORA, SP),
    ).toMatchObject({ ok: false, motivo: "intervalo_invalido" });
    expect(resolverPeriodoDoCatalogo({ periodo: "intervalo", de: "2026-12-01" }, AGORA, SP)).toMatchObject({
      ok: false,
      motivo: "intervalo_invalido",
    });
  });

  it("proximos sem dias (ou fora de 1..60) é recusado", () => {
    expect(resolverPeriodoDoCatalogo({ periodo: "proximos" }, AGORA, SP)).toMatchObject({
      ok: false,
      motivo: "dias_invalidos",
    });
    expect(resolverPeriodoDoCatalogo({ periodo: "proximos", dias: 61 }, AGORA, SP)).toMatchObject({
      ok: false,
      motivo: "dias_invalidos",
    });
  });

  it("o vocabulário é fechado e conhecido", () => {
    expect(PERIODOS_DO_CATALOGO).toContain("hoje");
    expect(PERIODOS_DO_CATALOGO).toContain("fim_de_semana");
    expect(PERIODOS_DO_CATALOGO).toContain("esta_semana");
    expect(PERIODOS_DO_CATALOGO).toContain("este_mes");
  });
});

describe("rotuloDeItemDatado — data pronta para o agente repetir", () => {
  it("formata no fuso da organização, com dia da semana e hora curta", () => {
    // Sábado 28/11/2026, 21:00 em São Paulo = 2026-11-29T00:00Z.
    expect(rotuloDeItemDatado(new Date("2026-11-29T00:00:00.000Z"), SP)).toBe("sáb 28/11, 21h");
    expect(rotuloDeItemDatado(new Date("2026-11-29T00:30:00.000Z"), SP)).toBe("sáb 28/11, 21h30");
  });
});
