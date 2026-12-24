/**
 * Bordas da novidade no fragmento que os testes de `fragmento.test.ts` não
 * tocam: tradução com markdown ou com o nome do produto, tela mal formada,
 * erro de digitação sozinho (sem os campos certos ao lado) e fragmento antigo
 * com campos de outro assunto.
 */
import { describe, expect, it } from "vitest";

import { FragmentoInvalido, parseFragmento } from "./fragmento";

function comCampos(extra: string[]): string {
  return [
    "---",
    "impacto: capacidade_nova",
    "secao: adicionado",
    "titulo: Uma capacidade nova",
    ...extra,
    "---",
    "",
    "O corpo que o operador lê.",
  ].join("\n");
}

const frase = "Agora dá para filtrar as conversas por etiqueta";
const ok = (extra: string[] = []) =>
  comCampos([`novidade: ${frase}`, "tela: /app/inbox", ...extra]);

describe("fragmento — bordas da novidade", () => {
  it("o erro de digitação sozinho (`novidades:` ou `telas:`) reprova, sem depender dos campos certos", () => {
    for (const chave of ["novidades", "telas", "novidade_pt", "tela_es"]) {
      const exec = () => parseFragmento("x.md", comCampos([`${chave}: ${frase}`]));
      expect(exec, chave).toThrow(FragmentoInvalido);
      expect(exec, chave).toThrow(/campo desconhecido/);
    }
  });

  it("o erro de digitação sem o valor também reprova", () => {
    expect(() => parseFragmento("x.md", comCampos(["novidades:"]))).toThrow(/campo desconhecido/);
  });

  it("markdown e marcação nas traduções são recusados com o nome do campo", () => {
    for (const campo of ["novidade_es", "novidade_en"]) {
      expect(() =>
        parseFragmento("x.md", ok([`${campo}: Ahora puedes **filtrar** por etiqueta`])),
      ).toThrow(new RegExp(campo));
    }
    for (const ruim of [
      "Agora há <b>filtro</b> por etiqueta",
      "Agora há filtro_por_etiqueta nas conversas",
      "# Agora há filtro por etiqueta",
      "+ Agora há filtro por etiqueta",
    ]) {
      expect(
        () => parseFragmento("x.md", comCampos([`novidade: ${ruim}`, "tela: /app/inbox"])),
        ruim,
      ).toThrow(/texto puro/);
    }
  });

  it("o nome do produto nas traduções é recusado, em qualquer caixa", () => {
    const conferencias = { nomeDoProduto: "Produtox" };
    expect(() =>
      parseFragmento("x.md", ok(["novidade_en: The PRODUTOX now filters by tag"]), conferencias),
    ).toThrow(/nome do produto/);
    expect(() =>
      parseFragmento("x.md", ok(["novidade_es: Ahora produtox filtra por etiqueta"]), conferencias),
    ).toThrow(/nome do produto/);
  });

  it("sem `nomeDoProduto` a conferência não roda (módulo puro, sem ambiente)", () => {
    expect(() =>
      parseFragmento(
        "x.md",
        comCampos(["novidade: O Produtox agora filtra por etiqueta", "tela: /app/inbox"]),
      ),
    ).not.toThrow();
  });

  it("tela com espaço, sem barra no fim da raiz ou fora de /app é recusada", () => {
    for (const tela of [
      "/app",
      "/app/inbox extra",
      "app/inbox",
      "//evil.example/app/x",
      "/apps/inbox",
      "/APP/inbox",
    ]) {
      expect(
        () => parseFragmento("x.md", comCampos([`novidade: ${frase}`, `tela: ${tela}`])),
        tela,
      ).toThrow(/`tela` precisa ser uma rota `\/app\/\.\.\.`/);
    }
  });

  it("tela inexistente reprova quando o catálogo é entregue, mesmo sendo uma rota /app bem formada", () => {
    expect(() =>
      parseFragmento("x.md", comCampos([`novidade: ${frase}`, "tela: /app/inbox/"]), {
        telasConhecidas: new Set(["/app/inbox"]),
      }),
    ).toThrow(/`tela: \/app\/inbox\/` não está no catálogo de navegação/);
  });

  it("frase só com espaços conta como vazia, não como frase", () => {
    expect(() =>
      parseFragmento("x.md", comCampos(["novidade:    ", "tela: /app/inbox"])),
    ).toThrow();
  });

  it("espaços em volta do valor são aparados e a tradução vazia vale como ausente", () => {
    const f = parseFragmento(
      "x.md",
      comCampos([`novidade:   ${frase}   `, "novidade_es:", "tela:  /app/inbox  "]),
    );
    expect(f.novidade).toEqual({ pt: frase, es: null, en: null, tela: "/app/inbox" });
  });

  it("fragmento antigo com campos de outro assunto segue válido e sem novidade", () => {
    expect(parseFragmento("x.md", comCampos(["autor: alguém", "issue: 6611"])).novidade).toBeNull();
  });
});
