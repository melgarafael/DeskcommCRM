import { describe, expect, it } from "vitest";

import { rotuloDoValorGuardado } from "@/lib/lgpd/documento";

describe("rotuloDoValorGuardado", () => {
  it("Brasil: o rótulo do país já é CPF e fica CPF, sem 'ou CPF'", () => {
    expect(rotuloDoValorGuardado("CPF")).toBe("CPF");
  });

  it("Portugal: NIF vira 'NIF ou CPF' — a coluna não guarda o tipo do documento", () => {
    expect(rotuloDoValorGuardado("NIF")).toBe("NIF ou CPF");
  });

  it("país hipotético: DNI vira 'DNI ou CPF' — a regra depende só do rótulo", () => {
    expect(rotuloDoValorGuardado("DNI")).toBe("DNI ou CPF");
  });

  it("rótulo vazio não gera ' ou CPF' solto: devolve CPF", () => {
    expect(rotuloDoValorGuardado("")).toBe("CPF");
  });
});
