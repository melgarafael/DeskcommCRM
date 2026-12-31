import { describe, expect, it } from "vitest";

import { buscarNegociosParaProposta, negocioParaPropostaPorId, padraoDoTitulo } from "./buscar-negocios";

const casa = (busca: string, titulo: string) => new RegExp(padraoDoTitulo(busca), "i").test(titulo);

describe("padraoDoTitulo", () => {
  it("ignora acento e caixa dos dois lados (#4413)", () => {
    expect(casa("instalacao", "Instalação elétrica")).toBe(true);
    expect(casa("ELÉTRICA", "instalacao eletrica")).toBe(true);
    expect(casa("joao", "Reforma do JOÃO")).toBe(true);
    expect(casa("pintura", "Instalação")).toBe(false);
  });

  it("palavras não adjacentes, na ordem", () => {
    expect(casa("reforma joao", "Reforma da cozinha do João")).toBe(true);
  });

  it("o que a pessoa digita nunca vira regex", () => {
    expect(casa("(a+b)", "orçamento (a+b)")).toBe(true);
    expect(casa("a.c", "abc")).toBe(false);
  });
});

type Chamada = [string, ...unknown[]];

/** Anota cada passo da consulta; toda consulta devolve a próxima resposta. */
function banco(respostas: { data: unknown; error: unknown }[]) {
  const consultas: Chamada[][] = [];
  const db = {
    from: (tabela: string) => {
      const passos: Chamada[] = [["from", tabela]];
      const resposta = respostas[consultas.length] ?? { data: [], error: null };
      consultas.push(passos);
      const cadeia: object = new Proxy(
        {},
        {
          get: (_alvo, nome: string) => {
            if (nome === "then") return (ok: (r: unknown) => void) => ok(resposta);
            return (...args: unknown[]) => {
              passos.push([nome, ...args]);
              return cadeia;
            };
          },
        },
      );
      return cadeia;
    },
  };
  return { db: db as never, consultas };
}

const linha = (id: string, criado: string) => ({
  id,
  title: id,
  contact_id: `c-${id}`,
  created_at: criado,
  contacts: { id: `c-${id}`, name: id, display_name: null, phone_number: null },
});

describe("buscarNegociosParaProposta", () => {
  it("toda consulta filtra a organização e exige contato", async () => {
    const { db, consultas } = banco([]);
    await buscarNegociosParaProposta(db, "org-a");
    await buscarNegociosParaProposta(db, "org-a", "maria");
    await negocioParaPropostaPorId(db, "org-a", "x");
    expect(consultas).toHaveLength(4);
    for (const passos of consultas) {
      expect(passos).toContainEqual(["eq", "organization_id", "org-a"]);
      expect(passos).toContainEqual(["not", "contact_id", "is", null]);
    }
  });

  it("junta título e contato sem repetir, do mais novo para o mais antigo", async () => {
    const { db } = banco([
      { data: [linha("a", "2026-01-01")], error: null },
      { data: [linha("b", "2026-02-01"), linha("a", "2026-01-01")], error: null },
    ]);
    expect((await buscarNegociosParaProposta(db, "org-a", "maria")).map((n) => n.id)).toEqual(["b", "a"]);
  });

  it("vírgula e parênteses não abrem outra condição no or=", async () => {
    const { db, consultas } = banco([]);
    await buscarNegociosParaProposta(db, "org-a", "x),organization_id.eq.(z");
    const or = consultas.flat().find(([nome]) => nome === "or")!;
    expect(or[1]).not.toMatch(/[(),]/);
  });

  it("telefone formatado busca pelos dígitos", async () => {
    const { db, consultas } = banco([]);
    await buscarNegociosParaProposta(db, "org-a", "99999-1234");
    const or = consultas.flat().find(([nome]) => nome === "or")!;
    expect(or[1]).toContain("phone_number.ilike.*999991234*");
  });

  it("erro do banco sobe, em vez de virar lista vazia", async () => {
    const { db } = banco([{ data: null, error: { message: "boom" } }]);
    await expect(buscarNegociosParaProposta(db, "org-a", "maria")).rejects.toEqual({ message: "boom" });
  });
});
