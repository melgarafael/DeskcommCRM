/**
 * Cercas estáticas do canal de recados (desenho: C15) sobre `lib/recados/`.
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const PASTA = path.join(process.cwd(), "lib/recados");
const fontes = readdirSync(PASTA)
  .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
  .map((f) => ({ arquivo: f, texto: readFileSync(path.join(PASTA, f), "utf8") }));

describe("cercas de lib/recados", () => {
  it("a varredura enxerga os módulos (senão o resto não prova nada)", () => {
    expect(fontes.map((f) => f.arquivo)).toEqual(expect.arrayContaining(["busca.ts", "exibicao.ts", "conteudo.ts"]));
  });

  it("o único `fetch` do canal está em busca.ts", () => {
    expect(fontes.filter((f) => /\bfetch\(/.test(f.texto)).map((f) => f.arquivo)).toEqual(["busca.ts"]);
  });

  it("nenhum dangerouslySetInnerHTML", () => {
    expect(fontes.filter((f) => f.texto.includes("dangerouslySetInnerHTML")).map((f) => f.arquivo)).toEqual([]);
  });

  it("o filtro de exibição não lê nada que identifique a instalação", () => {
    const filtro = fontes.find((f) => f.arquivo === "exibicao.ts")?.texto ?? "";
    expect(filtro.length).toBeGreaterThan(0);
    const codigo = filtro
      .split("\n")
      .filter((linha) => !/^\s*(\*|\/\/|\/\*)/.test(linha))
      .join("\n");
    expect(codigo).not.toMatch(/organiza|organization|dominio|domain|user|usuario|settings|process\.env|@\/lib\/env/i);
  });
});
