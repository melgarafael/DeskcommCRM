import { describe, expect, it } from "vitest";

import { contactCreateSchemaDoPais, contactPatchSchemaDoPais, mensagemDoTelefone, telefoneExtraCreateSchema } from "@/lib/schemas/contacts";
import { perfilDoPais } from "@/lib/legal/perfil-do-pais";

const BR = perfilDoPais("BR");
const PT = perfilDoPais("PT");

function telefone(schema: ReturnType<typeof contactCreateSchemaDoPais>, valor: string) {
  const r = schema.safeParse({ phone_number: valor });
  return r.success ? r.data.phone_number : `ERRO: ${r.error.issues[0]?.message}`;
}

describe("telefone do contato lido no país do telefone da organização", () => {
  it("organização com telefone em PY: o número nacional ganha o DDI do Paraguai", () => {
    const criar = contactCreateSchemaDoPais(BR, "PY");
    expect(telefone(criar, "0981 123 456")).toBe("+595981123456");
    expect(telefone(criar, "981123456")).toBe("+595981123456");
  });

  it("o PATCH lê igual", () => {
    const r = contactPatchSchemaDoPais(BR, "PY").safeParse({ phone_number: "0981123456" });
    expect(r.success && r.data.phone_number).toBe("+595981123456");
  });

  it("número de 10 dígitos NÃO é lido pela régua do DDD brasileiro quando o país é outro", () => {
    const criar = contactCreateSchemaDoPais(BR, "PY");
    expect(telefone(criar, "1198765432")).toMatch(/^ERRO/);
  });

  it("+ e 00 trazem o próprio país, seja qual for o padrão", () => {
    for (const pais of ["BR", "PY", "PT"] as const) {
      const criar = contactCreateSchemaDoPais(BR, pais);
      expect(telefone(criar, "+595 981 123456")).toBe("+595981123456");
      expect(telefone(criar, "00595981123456")).toBe("+595981123456");
    }
  });

  it("Brasil continua exatamente como era — com ou sem o país informado", () => {
    for (const criar of [contactCreateSchemaDoPais(BR), contactCreateSchemaDoPais(BR, "BR")]) {
      expect(telefone(criar, "(11) 99999-8888")).toBe("+5511999998888");
      expect(telefone(criar, "+5511999998888")).toBe("+5511999998888");
      expect(telefone(criar, "+1 (415) 555-1234")).toBe("+14155551234");
      expect(telefone(criar, "11 3322-4455")).toBe("+551133224455");
      expect(telefone(criar, "abc")).toMatch(/^ERRO/);
    }
  });

  it("sem o país informado, organização não brasileira segue aceitando só E.164", () => {
    const criar = contactCreateSchemaDoPais(PT);
    expect(telefone(criar, "+351912345678")).toBe("+351912345678");
    expect(telefone(criar, "912345678")).toMatch(/^ERRO/);
  });

  it("com o país informado, a organização portuguesa aceita o nacional dela", () => {
    expect(telefone(contactCreateSchemaDoPais(PT, "PT"), "912 345 678")).toBe("+351912345678");
  });
});

describe("mensagem do telefone", () => {
  it("fora do Brasil, o exemplo é o celular do país escolhido (da biblioteca), não escrito à mão", () => {
    const msg = mensagemDoTelefone(BR, "pt-BR", "PY");
    expect(msg).toMatch(/E\.164/);
    expect(msg).toMatch(/\+595\d{8,9}/);
  });

  it("sem país informado, a frase de antes — Brasil nacional, outros E.164 com o exemplo do perfil", () => {
    expect(mensagemDoTelefone(BR)).toMatch(/DDD \+ número/);
    expect(mensagemDoTelefone(PT)).toContain(PT.telefoneExemplo);
  });
});

describe("telefone extra: phone_country", () => {
  it("aceita ISO-2 em qualquer caixa e entrega maiúsculo", () => {
    const r = telefoneExtraCreateSchema.safeParse({ phone_number: "0981123456", phone_country: "py" });
    expect(r.success && r.data.phone_country).toBe("PY");
  });
  it("recusa o que não é país", () => {
    expect(telefoneExtraCreateSchema.safeParse({ phone_number: "0981123456", phone_country: "ZZ" }).success).toBe(false);
    expect(telefoneExtraCreateSchema.safeParse({ phone_number: "0981123456", phone_country: "PRY" }).success).toBe(false);
  });
  it("é opcional", () => {
    expect(telefoneExtraCreateSchema.safeParse({ phone_number: "11999998888" }).success).toBe(true);
  });
});
