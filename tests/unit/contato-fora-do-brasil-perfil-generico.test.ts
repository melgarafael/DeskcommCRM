// @vitest-environment node
/**
 * O PERFIL GENÉRICO ("Outro país") E OS CAMPOS QUE ELE GUIA (issue #5285).
 *
 * O Brasil e Portugal continuam com o caminho de sempre. Um país fora dos dois
 * — aqui o perfil genérico `XX` — não pede CPF, CEP nem UF: o documento é texto
 * livre sem dígito verificador, o endereço esconde CEP/UF e o contato nasce
 * com nome e um identificador (e-mail ou telefone), como a tela promete.
 */
import { describe, expect, it } from "vitest";

import {
  camposDoFormularioDeContato,
  PAIS_GENERICO,
  paisesOferecidos,
  perfilDoPais,
} from "@/lib/legal/perfil-do-pais";
import { contactCreateSchemaDoPais, contactPatchSchemaDoPais } from "@/lib/schemas/contacts";

describe("perfil genérico de país (issue #5285)", () => {
  it("é um perfil conhecido, oferecido no seletor e sem citação de lei", () => {
    const perfil = perfilDoPais(PAIS_GENERICO);
    expect(perfil.codigo).toBe("XX");
    expect(perfil.nome).toBe("Outro país");
    expect(perfil.lei).toBeNull();
    expect(paisesOferecidos().map((p) => p.codigo)).toContain(PAIS_GENERICO);
  });

  it("documento é texto livre, sem validação de dígito", () => {
    const perfil = perfilDoPais(PAIS_GENERICO);
    expect(perfil.documento.rotulo).toBe("Documento");
    expect(perfil.documento.confereDigito).toBe(false);
    expect(perfil.documento.valida("003862011LA042")).toBe(true);
    expect(perfil.documento.valida("qualquer coisa")).toBe(true);
    expect(perfil.documento.valida("")).toBe(false);
    expect(perfil.documento.normaliza("  BI-123  ")).toBe("BI-123");
  });

  it("esconde CEP e UF fora de Brasil e Portugal; Brasil e Portugal continuam iguais", () => {
    expect(camposDoFormularioDeContato(perfilDoPais("BR"))).toMatchObject({
      usaCep: true,
      usaUf: true,
    });
    expect(camposDoFormularioDeContato(perfilDoPais("PT"))).toMatchObject({
      usaCep: true,
      usaUf: true,
    });
    expect(camposDoFormularioDeContato(perfilDoPais("XX"))).toMatchObject({
      usaCep: false,
      usaUf: false,
    });
  });

  it("o schema do país aceita contato só com nome e e-mail, ou nome e telefone", () => {
    const criar = contactCreateSchemaDoPais(perfilDoPais("XX"));
    expect(criar.safeParse({ name: "Ana", email: "ana@example.test" }).success).toBe(true);
    expect(criar.safeParse({ name: "Ana", phone_number: "+244923456789" }).success).toBe(true);
  });

  it("o schema aceita o documento livre e uma província com mais de duas letras", () => {
    const criar = contactCreateSchemaDoPais(perfilDoPais("XX"));
    const r = criar.safeParse({
      name: "Ana",
      cpf: "BI 003862011LA042",
      state: "Província de Benguela",
      city: "Lobito",
    });
    expect(r.success).toBe(true);

    const patch = contactPatchSchemaDoPais(perfilDoPais("XX"));
    expect(
      patch.safeParse({ cpf: "003862011LA042", state: "Província de Benguela" }).success,
    ).toBe(true);
  });

  it("o Brasil continua recusando CPF inválido e UF com mais de duas letras", () => {
    const criar = contactCreateSchemaDoPais(perfilDoPais("BR"));
    expect(criar.safeParse({ cpf: "123.456.789-00" }).success).toBe(false);
    expect(criar.safeParse({ cpf: "529.982.247-25" }).success).toBe(true);
    expect(criar.safeParse({ state: "PAR" }).success).toBe(false);
    expect(criar.safeParse({ state: "PR" }).success).toBe(true);
  });
});
