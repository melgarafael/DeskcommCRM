import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { main } from "@/scripts/cortar-release";

/**
 * Fumaça do CLI de corte, em modo conferência.
 *
 * O CLI carrega o catálogo de navegação e a marca com `import()`, só no caminho
 * que confere ou escreve. Isso é o que mantém `--versao-do-changelog` (o job de
 * tag do `release.yml`) fora do grafo do aplicativo — e é também um caminho que
 * nenhum outro teste exercita: os testes de `lib/release/` chamam as funções
 * puras, não a casca. Se o `import()` quebrar (caminho errado, alias que o `tsx`
 * não resolve), o corte só falharia no PR de release, que é tarde.
 *
 * Nada é escrito: o teste compara o CHANGELOG, as novidades e `.changes/` antes
 * e depois.
 */
const RAIZ = process.cwd();
const ARQUIVOS = ["CHANGELOG.md", "lib/novidades/novidades.json"];

function fotografia(): Record<string, string> {
  const foto: Record<string, string> = {};
  for (const arquivo of ARQUIVOS) foto[arquivo] = fs.readFileSync(path.join(RAIZ, arquivo), "utf8");
  const dir = path.join(RAIZ, ".changes");
  for (const f of fs.existsSync(dir) ? fs.readdirSync(dir).sort() : []) {
    foto[`.changes/${f}`] = fs.readFileSync(path.join(dir, f), "utf8");
  }
  return foto;
}

function capturarSaida() {
  const out: string[] = [];
  const err: string[] = [];
  vi.spyOn(process.stdout, "write").mockImplementation((c) => (out.push(String(c)), true));
  vi.spyOn(process.stderr, "write").mockImplementation((c) => (err.push(String(c)), true));
  return { out, err };
}

afterEach(() => vi.restoreAllMocks());

describe("cortar-release em modo conferência", () => {
  it("confere os fragmentos com o catálogo real e não escreve nada", async () => {
    const antes = fotografia();
    const saida = capturarSaida();

    // Com fragmentos: 0 (mostra o número). Sem fragmentos: 0 ("já cortado") ou 1
    // ("nenhum fragmento"). O que NUNCA pode acontecer é lançar.
    const codigo = await main([]);
    expect([0, 1]).toContain(codigo);

    const tudo = [...saida.out, ...saida.err].join("");
    expect(tudo).not.toMatch(
      /Cannot find|ERR_MODULE_NOT_FOUND|is not a function|fragmento\(s\) inválido/,
    );
    if (codigo === 0 && !/já cortado/.test(tudo)) expect(tudo).toMatch(/nada foi escrito/);

    expect(fotografia()).toEqual(antes);
  });

  it("`--versao-do-changelog` imprime só o número e não escreve nada", async () => {
    const antes = fotografia();
    const saida = capturarSaida();
    expect(await main(["--versao-do-changelog"])).toBe(0);
    expect(saida.out.join("")).toMatch(/^\d+\.\d+\.\d+\n$/);
    expect(saida.err).toEqual([]);
    expect(fotografia()).toEqual(antes);
  });

  it("argumento desconhecido é recusado sem tocar em nada", async () => {
    const saida = capturarSaida();
    expect(await main(["--escrevre"])).toBe(2);
    expect(saida.err.join("")).toMatch(/argumento desconhecido: --escrevre/);
  });
});
