import { describe, expect, it } from "vitest";

import { hashCpf } from "@/lib/contacts/cpf";
import { empresaEhDoTitular } from "@/lib/lgpd/empresa-do-titular";

const CPF = "52998224725";
const OUTRO_CPF = "11144477735";

const mei = {
  legal_name: `JOAO CARLOS DA SILVA ${CPF}`,
  legal_nature: "Empresário (Individual)",
  normalized_cnpj: "11222333000181",
};
const titular = (nome: string | null, cpf?: string) => ({
  nome,
  cpf_hash: cpf ? hashCpf(cpf) : null,
});

describe("a empresa que é o próprio titular", () => {
  it.each([
    ["CPF da razão social igual ao da ficha", mei, titular("Joãozinho", CPF)],
    [
      "razão social com a raiz do CNPJ na frente",
      { ...mei, legal_name: `11.222.333 JOÃO CARLOS DA SILVA ${CPF}` },
      titular("João Carlos da Silva", CPF),
    ],
    [
      "razão social com o sufixo ME",
      { ...mei, legal_name: `JOAO CARLOS DA SILVA ${CPF} - ME` },
      titular("João Carlos da Silva", CPF),
    ],
    ["natureza ainda não consultada, CPF no nome", { ...mei, legal_nature: null }, titular(null, CPF)],
    [
      "ФОП com o número fiscal pessoal",
      {
        legal_name: "ФОП Іваненко Іван Іванович",
        legal_nature: "sole_proprietor",
        normalized_cnpj: "1759013776",
      },
      titular("Іваненко Іван Іванович", "1759013776"),
    ],
  ])("vai: %s", (_caso, empresa, pessoa) => {
    expect(empresaEhDoTitular(empresa, pessoa)).toBe(true);
  });
});

describe("a empresa que é de outra pessoa, ou de uma pessoa jurídica", () => {
  it.each([
    ["funcionária do MEI", mei, titular("Maria Souza", OUTRO_CPF)],
    ["funcionária sem CPF na ficha", mei, titular("Maria Souza")],
    ["homônimo com outro CPF", mei, titular("João Carlos da Silva", OUTRO_CPF)],
    ["homônimo exato, ficha sem CPF", mei, titular("João Carlos da Silva")],
    [
      "ФОП com o mesmo nome, ficha sem o número fiscal",
      {
        legal_name: "ФОП Іваненко Іван Іванович",
        legal_nature: "sole_proprietor",
        normalized_cnpj: "1759013776",
      },
      titular("Іваненко Іван Іванович"),
    ],
    [
      "empresa sem documento de pessoa, homônimo exato",
      { ...mei, legal_name: "JOAO CARLOS DA SILVA - ME" },
      titular("João Carlos da Silva"),
    ],
    [
      "empresa sem documento de pessoa, homônimo com CPF na ficha",
      { ...mei, legal_name: "11.222.333 JOÃO CARLOS DA SILVA" },
      titular("João Carlos da Silva", CPF),
    ],
    ["parte do nome", mei, titular("João Silva")],
    ["só o primeiro nome", { ...mei, legal_name: "JOAO" }, titular("João")],
    ["titular sem nome e sem CPF", { ...mei, legal_name: null }, titular(null)],
    [
      "limitada com o nome do sócio",
      { ...mei, legal_nature: "Sociedade Empresária Limitada" },
      titular("João Carlos da Silva", CPF),
    ],
    [
      "EIRELI, que é pessoa jurídica",
      {
        ...mei,
        legal_nature: "Empresa Individual de Responsabilidade Limitada (de Natureza Empresária)",
      },
      titular("João Carlos da Silva", CPF),
    ],
    [
      "natureza desconhecida e só o nome igual",
      { ...mei, legal_name: "JOAO CARLOS DA SILVA", legal_nature: null },
      titular("João Carlos da Silva"),
    ],
  ])("não vai: %s", (_caso, empresa, pessoa) => {
    expect(empresaEhDoTitular(empresa, pessoa)).toBe(false);
  });
});
