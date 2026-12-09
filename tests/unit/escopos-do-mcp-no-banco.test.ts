/**
 * O BANCO ACEITA EXATAMENTE OS ESCOPOS QUE O CÓDIGO CONHECE — nem um a mais, nem um a menos.
 *
 * ## O defeito, medido
 *
 * O #5313 fez a conexão OAuth do MCP passar a conceder `contacts:write` e
 * `conversations:write` com "Ler e alterar" marcado. O código ficou certo
 * (`ESCOPOS_CONHECIDOS` em `lib/mcp/oauth/config.ts`), mas as constraints
 * `mcp_oauth_codigos_escopos_check` e `mcp_oauth_concessoes_escopos_check`
 * continuavam com o vocabulário antigo, `['mcp:read', 'mcp:write']`. Resultado no
 * e2e: o `insert` do código batia em `23514`, o consentimento virava 500 e a tela
 * travava — o `scope` que o cliente recebia nunca chegava a existir.
 *
 * Nenhum gate viu, porque a lista de escopos vive em DOIS artefatos de naturezas
 * diferentes: um `as const` em TypeScript, uma constraint em SQL. Um `tsc` verde e
 * um `baseline.sql` aplicável não dizem nada sobre a INTERSEÇÃO dos dois.
 *
 * ## O que esta cerca compara
 *
 * O `baseline.sql` — que é o que `install.sh`/`update.sh` aplicam e, portanto, o
 * que a instalação de cliente vai ter —, com a definição vencedora de cada
 * constraint (a ÚLTIMA do arquivo; o apêndice reescreve a do bloco canônico), de
 * um lado; `ESCOPOS_CONHECIDOS` do outro. Igualdade de CONJUNTO, nos dois
 * sentidos: se o código ganhar um escopo sem a constraint, o vermelho aponta qual
 * falta; se a constraint abrir um escopo que o código não anuncia, o vermelho
 * aponta qual sobra. Essa segunda direção é a que impede alguém de "resolver" o
 * 23514 alargando o check à mão e esquecendo o `scopes_supported`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { ESCOPOS_CONHECIDOS } from "@/lib/mcp/oauth/config";

const BASELINE = join(process.cwd(), "supabase", "baseline.sql");

const CONSTRAINTS = ["mcp_oauth_codigos_escopos_check", "mcp_oauth_concessoes_escopos_check"] as const;

/** Os literais do `check (…)` da ÚLTIMA definição da constraint no arquivo. */
function vocabularioDoBanco(sql: string, constraint: string): string[] {
  const re = new RegExp(`${constraint}[\\s\\S]{0,200}?escopos <@ array\\[([^\\]]*)\\]`, "g");
  let ultima: string | null = null;
  for (const m of sql.matchAll(re)) ultima = m[1] ?? null;
  expect(ultima, `o baseline não declara ${constraint}`).not.toBeNull();
  return [...ultima!.matchAll(/'([^']+)'/g)].map((m) => m[1]!);
}

describe("escopos do OAuth do MCP: o banco aceita o que o código conhece", () => {
  it("controle: o baseline existe e declara as duas constraints", () => {
    const sql = readFileSync(BASELINE, "utf8");
    expect(sql.length).toBeGreaterThan(100_000);
    for (const c of CONSTRAINTS) expect(sql).toContain(c);
  });

  for (const constraint of CONSTRAINTS) {
    it(`${constraint} tem exatamente ESCOPOS_CONHECIDOS`, () => {
      const banco = vocabularioDoBanco(readFileSync(BASELINE, "utf8"), constraint);
      const codigo = [...ESCOPOS_CONHECIDOS];

      expect(banco.length).toBeGreaterThan(0);
      expect([...new Set(banco)]).toHaveLength(banco.length);
      // Dois sentidos, com o nome do valor na mensagem: "diferem" não conserta nada.
      expect(codigo.filter((e) => !banco.includes(e)), "no código e fora do banco").toEqual([]);
      expect(banco.filter((e) => !codigo.includes(e as never)), "no banco e fora do código").toEqual([]);
    });
  }
});
