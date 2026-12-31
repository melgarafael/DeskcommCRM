import { describe, expect, it } from "vitest";

import { lerRegrasDaEtapa } from "@/lib/conversoes/regras-google";

/**
 * `lerRegrasDaEtapa` devolve as regras de uma etapa e o consumidor lê
 * `regras[0]!.eventName` para achar a chave do livro-razão (#5359, nota menor).
 * Hoje todas as linhas da etapa gravam o mesmo `event_name`, mas a leitura não
 * pode depender da ordem que o banco devolve: sem `order`, duas linhas com
 * nomes diferentes escolhem o evento por sorte.
 */
function adminQueRegistra() {
  const ordens: Array<{ coluna: string; opcoes?: { ascending?: boolean } }> = [];
  const admin = {
    from: () => {
      const q = {
        select: () => q,
        eq: () => q,
        order: (coluna: string, opcoes?: { ascending?: boolean }) => {
          ordens.push({ coluna, opcoes });
          return q;
        },
        then: (resolver: (v: unknown) => unknown) => resolver({ data: [], error: null }),
      };
      return q;
    },
  };
  return { admin, ordens };
}

describe("a leitura das regras da etapa tem ordem declarada (#5359)", () => {
  it("ordena por configured_at e desempata por id", async () => {
    const { admin, ordens } = adminQueRegistra();
    await lerRegrasDaEtapa(admin as never, "org-A", "etapa-1");
    expect(ordens).toEqual([
      { coluna: "configured_at", opcoes: { ascending: true } },
      { coluna: "id", opcoes: { ascending: true } },
    ]);
  });
});
