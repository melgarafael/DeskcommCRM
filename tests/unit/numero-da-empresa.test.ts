/**
 * O número da empresa segue o país e o tipo. Na Ucrânia o campo é um só
 * («Код ЄДРПОУ»), mas pessoa jurídica confere ЄДРПОУ, e FOP e pessoa física
 * conferem РНОКПП. Nos outros países, a régua do CNPJ de antes.
 */
import { describe, expect, it } from "vitest";

import {
  formataNumero,
  mensagemDeNumeroInvalido,
  normalizaNumero,
} from "@/lib/crm-b2b/numero-da-empresa";
import {
  aplicarDiagnostico,
  cnpjInvalido,
  gravacaoDoAgente,
  lerDiagnostico,
  textosDoDiagnostico,
} from "@/lib/contacts/diagnostico-do-contato";
import { MENSAGEM_DE_CNPJ_INVALIDO } from "@/lib/crm-b2b/normalize";
import { paisesOferecidos, perfilDoPais } from "@/lib/legal/perfil-do-pais";

const UA = perfilDoPais("UA");
const REGISTRO = UA.empresa.registro;
const EDRPOU = "32855961";
const RNOKPP = "1759013776";

describe("perfil UA", () => {
  it("é oferecido no seletor, com o rótulo do número", () => {
    expect(paisesOferecidos().map((p) => p.codigo)).toContain("UA");
    expect(UA.empresa.rotuloNumero).toBe("Код ЄДРПОУ");
  });
});

describe("o número na Ucrânia", () => {
  it("pessoa jurídica: ЄДРПОУ sim, РНОКПП não", () => {
    expect(normalizaNumero(EDRPOU, REGISTRO, "legal_entity")).toBe(EDRPOU);
    expect(formataNumero(EDRPOU, REGISTRO)).toBe(EDRPOU);
    expect(normalizaNumero(RNOKPP, REGISTRO, "legal_entity")).toBeNull();
  });

  it.each(["sole_proprietor", "individual"] as const)("%s: РНОКПП sim, ЄДРПОУ não", (tipo) => {
    expect(normalizaNumero(RNOKPP, REGISTRO, tipo)).toBe(RNOKPP);
    expect(normalizaNumero(EDRPOU, REGISTRO, tipo)).toBeNull();
  });

  it("sem tipo (importação), vale qualquer um dos dois que feche o dígito", () => {
    expect(normalizaNumero(EDRPOU, REGISTRO)).toBe(EDRPOU);
    expect(normalizaNumero(RNOKPP, REGISTRO)).toBe(RNOKPP);
    expect(normalizaNumero("12345678901234", REGISTRO)).toBeNull();
  });

  it("a recusa diz qual documento era esperado", () => {
    expect(mensagemDeNumeroInvalido(REGISTRO, "legal_entity")).toContain("ЄДРПОУ");
    expect(mensagemDeNumeroInvalido(REGISTRO, "sole_proprietor")).toContain("РНОКПП");
  });
});

describe("os outros países não mudam", () => {
  it.each(["BR", "PT", null])("%s não tem régua própria: continua o CNPJ", (pais) => {
    const registro = perfilDoPais(pais).empresa.registro;
    expect(registro).toBeUndefined();
    expect(normalizaNumero("11222333000181", registro)).toBe("11222333000181");
    expect(formataNumero("11222333000181", registro)).toBe("11.222.333/0001-81");
    expect(normalizaNumero(EDRPOU, registro, "legal_entity")).toBeNull();
    expect(mensagemDeNumeroInvalido(registro)).toBe(MENSAGEM_DE_CNPJ_INVALIDO);
  });
});

describe("diagnóstico do contato", () => {
  const vazio = textosDoDiagnostico({});

  it.each([EDRPOU, RNOKPP])("na Ucrânia grava %s e volta a mostrar", (numero) => {
    const gravado = aplicarDiagnostico({}, vazio, { ...vazio, cnpj: numero }, "", undefined, REGISTRO);
    expect(gravado).toEqual({ documento_cnpj: numero });
    expect(textosDoDiagnostico(lerDiagnostico(gravado, REGISTRO), REGISTRO).cnpj).toBe(numero);
  });

  it("na Ucrânia recusa dígito errado", () => {
    expect(cnpjInvalido("32855962", REGISTRO)).toBe(true);
    expect(cnpjInvalido(EDRPOU, REGISTRO)).toBe(false);
  });

  it("a IA não apaga o ЄДРПОУ que a equipe gravou", () => {
    const ficha = { documento_cnpj: EDRPOU };
    expect(gravacaoDoAgente(ficha, { cnpj: "11222333000181" }, null)).toMatchObject({
      ok: false,
      motivo: "campo_da_organizacao",
    });
  });

  it("sem régua do país, o ЄДРПОУ continua recusado", () => {
    expect(aplicarDiagnostico({}, vazio, { ...vazio, cnpj: EDRPOU }, "")).toEqual({});
  });
});
