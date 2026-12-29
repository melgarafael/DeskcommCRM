import { describe, expect, it } from "vitest";

import { avisoDaTaxaDePassagens, avisoDoRegistroDePassagens, taxaDePassagensVale } from "./aviso-do-registro-de-passagens";

const FIM = "2026-08-31T23:59:59.999Z";
const t = (texto: string) => texto;
const fmt = (iso: string) => new Date(iso).toLocaleDateString("pt-BR", { timeZone: "UTC" });
const NAO_EXISTIA = "Neste período, as passagens para uma pessoa ainda não eram registradas.";

describe("avisoDoRegistroDePassagens", () => {
  it("sem data, ou com a chave ausente (banco ainda não atualizado), não avisa", () => {
    expect(avisoDoRegistroDePassagens(null, FIM, fmt, t)).toBeNull();
    expect(avisoDoRegistroDePassagens(undefined, FIM, fmt, t)).toBeNull();
  });

  it("registro que começou no meio do período: diz desde quando", () => {
    expect(avisoDoRegistroDePassagens("2026-08-01T00:00:00Z", FIM, fmt, t)).toBe(
      "Contado desde 01/08/2026. Antes disso, as passagens para uma pessoa não eram registradas.",
    );
  });

  it("período inteiro anterior ao registro: compara o INSTANTE, não o texto", () => {
    expect(avisoDoRegistroDePassagens(FIM, FIM, fmt, t)).toBe(NAO_EXISTIA);
    // O banco devolve o fim com o milissegundo a mais e em outro formato.
    expect(avisoDoRegistroDePassagens("2026-09-01T00:00:00+00:00", FIM, fmt, t)).toBe(NAO_EXISTIA);
    // O mesmo instante em outro fuso: como texto, viria ANTES do fim.
    expect(avisoDoRegistroDePassagens("2026-08-31T21:00:00-03:00", FIM, fmt, t)).toBe(NAO_EXISTIA);
    // E o contrário: como texto viria DEPOIS, mas é uma hora antes do fim.
    expect(avisoDoRegistroDePassagens("2026-09-01T01:59:59.999+03:00", FIM, fmt, t)).toBe(
      "Contado desde 31/08/2026. Antes disso, as passagens para uma pessoa não eram registradas.",
    );
  });
});

describe("a taxa só vale com o período todo coberto pelo registro", () => {
  const DESDE = "2026-08-10T15:30:00+00:00";
  const aviso = (de: string, ate: string, desde: string | null | undefined = DESDE) =>
    avisoDaTaxaDePassagens(desde, { from: de, to: ate }, fmt, t);

  it("registro no meio do período: a taxa não vale, e o aviso diz a partir de quando escolher", () => {
    expect(taxaDePassagensVale(DESDE, "2026-08-09")).toBe(false);
    expect(aviso("2026-08-09", "2026-08-31")).toBe(
      "A contagem de passagens para uma pessoa começou em 10/08/2026. Para ver a taxa, escolha um período a partir dessa data.",
    );
  });

  it("seguir o aviso resolve: o dia em que o registro começou, mesmo no meio do dia, conta como coberto", () => {
    expect(taxaDePassagensVale(DESDE, "2026-08-10")).toBe(true);
    // 22h30 em São Paulo: a data mostrada é a UTC (dia 11), e é a partir dela que vale.
    expect(taxaDePassagensVale("2026-08-10T22:30:00-03:00", "2026-08-10")).toBe(false);
    expect(taxaDePassagensVale("2026-08-10T22:30:00-03:00", "2026-08-11")).toBe(true);
  });

  it("registro começou depois da meia-noite do primeiro dia: a taxa vale, e o aviso diz desde quando conta", () => {
    const contado = "Contado desde 10/08/2026. Antes disso, as passagens para uma pessoa não eram registradas.";
    expect(aviso("2026-08-10", "2026-08-31")).toBe(contado);
    expect(aviso("2026-08-10", "2026-08-10", "2026-08-10T22:00:00+00:00")).toBe(contado);
    expect(aviso("2026-08-10", "2026-08-31", "2026-08-10T00:00:00+00:00")).toBeNull();
    expect(aviso("2026-08-11", "2026-08-31")).toBeNull();
  });

  it("período inteiro anterior: não vale, mesmo sendo de um dia só", () => {
    expect(taxaDePassagensVale("2026-08-10T00:00:00+00:00", "2026-08-09")).toBe(false);
    expect(aviso("2026-08-09", "2026-08-09", "2026-08-10T00:00:00+00:00")).toBe(NAO_EXISTIA);
  });

  it("sem data, ou com a chave ausente: vale, sem aviso", () => {
    expect(taxaDePassagensVale(null, "2026-08-01")).toBe(true);
    expect(taxaDePassagensVale(undefined, "2026-08-01")).toBe(true);
    expect(aviso("2026-08-01", "2026-08-31", null)).toBeNull();
  });
});
