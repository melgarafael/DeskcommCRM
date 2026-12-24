import { describe, expect, it } from "vitest";

import { avisoDoRegistroDePassagens } from "./aviso-do-registro-de-passagens";

const FIM = "2026-08-31T23:59:59.999Z";
const t = (texto: string) => texto;
const fmt = (iso: string) => new Date(iso).toLocaleDateString("pt-BR", { timeZone: "UTC" });
const NAO_EXISTIA = "Neste período este registro ainda não existia.";

describe("avisoDoRegistroDePassagens", () => {
  it("sem data, ou com a chave ausente (banco ainda não atualizado), não avisa", () => {
    expect(avisoDoRegistroDePassagens(null, FIM, fmt, t)).toBeNull();
    expect(avisoDoRegistroDePassagens(undefined, FIM, fmt, t)).toBeNull();
  });

  it("registro que começou no meio do período: diz desde quando", () => {
    expect(avisoDoRegistroDePassagens("2026-08-01T00:00:00Z", FIM, fmt, t)).toBe(
      "Contado desde 01/08/2026. Antes disso, este registro não existia.",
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
      "Contado desde 31/08/2026. Antes disso, este registro não existia.",
    );
  });
});
