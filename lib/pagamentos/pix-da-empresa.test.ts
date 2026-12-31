import { describe, expect, it } from "vitest";

import { ehCodigoPix } from "@/lib/messaging/codigo-pix";

import { chaveDaEmpresa, montarCodigoPix, pixDaEmpresaSchema } from "./pix-da-empresa";

const ALEATORIA = "123e4567-e12b-12d1-a456-426655440000";

/** Desmonta o código como um aplicativo de banco faria. */
function ler(codigo: string): Record<string, string> {
  const campos: Record<string, string> = {};
  for (let i = 0; i < codigo.length; ) {
    const tamanho = Number(codigo.slice(i + 2, i + 4));
    campos[codigo.slice(i, i + 2)] = codigo.slice(i + 4, i + 4 + tamanho);
    i += 4 + tamanho;
  }
  return campos;
}

describe("a chave da empresa", () => {
  it("aceita a aleatória e o CNPJ, e só eles", () => {
    expect(chaveDaEmpresa(` ${ALEATORIA.toUpperCase()} `)).toBe(ALEATORIA);
    expect(chaveDaEmpresa("11.222.333/0001-81")).toBe("11222333000181");
    for (const s of ["11.222.333/0001-80", "249.715.637-92", "loja@exemplo.com", "+5511999998888", ""]) expect(chaveDaEmpresa(s), s).toBeNull();
  });

  it("nome ou cidade que somem sem acento e símbolo são recusados", () => {
    const base = { chave: ALEATORIA, nome: "Clínica São José", cidade: "São Paulo" };
    expect(pixDaEmpresaSchema.safeParse(base).success).toBe(true);
    expect(pixDaEmpresaSchema.safeParse({ ...base, nome: "東京" }).success).toBe(false);
    expect(pixDaEmpresaSchema.safeParse({ ...base, cidade: "--" }).success).toBe(false);
  });
});

describe("montarCodigoPix", () => {
  const pix = { chave: ALEATORIA, nome: "Clínica São José da Boa Vista Ltda.", cidade: "São José dos Campos" };

  it("fecha com o CRC do padrão e leva valor, chave e referência", () => {
    const codigo = montarCodigoPix(pix, 15_005, "ABC123");
    expect(ehCodigoPix(codigo)).toBe(true);
    const c = ler(codigo);
    expect(c["54"]).toBe("150.05");
    expect(c["53"]).toBe("986");
    expect(ler(c["26"]!)).toEqual({ "00": "br.gov.bcb.pix", "01": ALEATORIA });
    expect(ler(c["62"]!)).toEqual({ "05": "ABC123" });
    expect(c["59"]).toBe("CLINICA SAO JOSE DA BOA V");
    expect(c["60"]).toBe("SAO JOSE DOS CA");
    expect(ler(montarCodigoPix(pix, 1, "A"))["54"]).toBe("0.01");
  });

  it("bate com o exemplo publicado do padrão (CRC conhecido)", () => {
    // Manual do BR Code, Banco Central: exemplo estático, CRC 1D3D.
    expect(ehCodigoPix("00020126580014br.gov.bcb.pix0136123e4567-e12b-12d1-a456-4266554400005204000053039865802BR5913Fulano de Tal6008BRASILIA62070503***63041D3D")).toBe(true);
  });
});
