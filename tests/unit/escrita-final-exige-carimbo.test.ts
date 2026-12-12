import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * A ESCRITA FINAL DO JOB LEVA O CARIMBO DO CLAIM.
 *
 * `completeJob`, `failJob`, `cancelJob` e `rescheduleJob` (`lib/agent-engine/queue/queue.ts`)
 * recebem o carimbo como opcional, e sem ele a guarda vira só `locked_by`, que é
 * um por PROCESSO: a escrita de uma execução que perdeu o job casava com o claim
 * NOVO de outra execução do mesmo worker. Medido em
 * `tests/invariants/escrita-final-sem-carimbo.test.ts`.
 *
 * O parâmetro continua opcional porque os testes montam o job sem claim. Quem
 * guarda a produção é esta cerca: toda chamada em `lib/` e `workers/` passa um
 * carimbo que não pode faltar (`carimboExigido(...)`, que lança, ou
 * `claim.acquired_at` de um claim já conferido). `claimOfJob(job)?.acquired_at`
 * é o que ela barra: o `?.` transformava a falta do carimbo na guarda fraca, sem
 * erro.
 *
 * As chamadas são lidas pelo parser do TypeScript, não por linha: a chamada de
 * várias linhas é a forma comum aqui, e um grep de linha não veria o argumento
 * da linha de baixo.
 */
const RAIZ = process.cwd();
const FUNCOES = new Set(["completeJob", "failJob", "cancelJob", "rescheduleJob", "adiarAteORecarregar"]);
// Onde as funções nascem: lá o carimbo é o próprio parâmetro.
const DEFINICOES = new Set(["lib/agent-engine/queue/queue.ts", "lib/agent-engine/queue/espera-de-saldo.ts"]);

function* fontes(dir: string): Generator<string> {
  for (const entrada of readdirSync(dir, { withFileTypes: true })) {
    if (entrada.name === "node_modules" || entrada.name.startsWith(".")) continue;
    const caminho = join(dir, entrada.name);
    if (entrada.isDirectory()) yield* fontes(caminho);
    else if (/\.tsx?$/.test(entrada.name) && !/\.test\.tsx?$/.test(entrada.name)) yield caminho;
  }
}

/** As chamadas às funções da escrita final que NÃO levam um carimbo obrigatório. */
export function chamadasSemCarimbo(arquivo: string, fonte: string): string[] {
  const src = ts.createSourceFile(arquivo, fonte, ts.ScriptTarget.Latest, true);
  const ruins: string[] = [];
  const visitar = (no: ts.Node): void => {
    if (ts.isCallExpression(no)) {
      const alvo = no.expression;
      const nome = ts.isIdentifier(alvo) ? alvo.text : ts.isPropertyAccessExpression(alvo) ? alvo.name.text : "";
      if (FUNCOES.has(nome)) {
        const args = no.arguments.map((a) => a.getText(src)).join(", ");
        const carimboOpcional = /\?\.acquired_at/.test(args);
        const carimboExigido = /carimboExigido\(|\bclaim\.acquired_at\b/.test(args);
        if (carimboOpcional || !carimboExigido) {
          const linha = src.getLineAndCharacterOfPosition(no.getStart(src)).line + 1;
          ruins.push(`${arquivo}:${linha} ${nome}(…)`);
        }
      }
    }
    ts.forEachChild(no, visitar);
  };
  visitar(src);
  return ruins;
}

describe("a escrita final do job leva o carimbo do claim", () => {
  it("nenhuma chamada em lib/ e workers/ fica sem carimbo obrigatório", () => {
    const ruins: string[] = [];
    let chamadas = 0;
    for (const pasta of ["lib", "workers"]) {
      for (const caminho of fontes(join(RAIZ, pasta))) {
        const rel = relative(RAIZ, caminho).replaceAll("\\", "/");
        if (DEFINICOES.has(rel)) continue;
        const fonte = readFileSync(caminho, "utf-8");
        if (![...FUNCOES].some((f) => fonte.includes(f))) continue;
        chamadas += (fonte.match(/\b(completeJob|failJob|cancelJob|rescheduleJob|adiarAteORecarregar)\(/g) ?? []).length;
        ruins.push(...chamadasSemCarimbo(rel, fonte));
      }
    }
    // A cerca precisa achar as chamadas, senão passa vazia.
    expect(chamadas).toBeGreaterThan(10);
    expect(ruins).toEqual([]);
  });

  it("CONTROLE: a regra acusa o carimbo opcional, a falta de carimbo e a chamada de várias linhas", () => {
    expect(chamadasSemCarimbo("x.ts", `await completeJob(pool, id, w, undefined, claimOfJob(job)?.acquired_at);`)).toHaveLength(1);
    expect(chamadasSemCarimbo("x.ts", `await failJob(pool, id, w, err);`)).toHaveLength(1);
    expect(
      chamadasSemCarimbo(
        "x.ts",
        `await rescheduleJob(pool, id, w, {\n  delayMs: 1,\n  reason: "r",\n  acquiredAt: claimOfJob(job)?.acquired_at,\n});`,
      ),
    ).toHaveLength(1);
    expect(chamadasSemCarimbo("x.ts", `await cancelJob(pool, id, w, "r", carimboExigido(claimOfJob(job)));`)).toEqual([]);
    expect(chamadasSemCarimbo("x.ts", `await failJob(pool, id, w, err, claim.acquired_at);`)).toEqual([]);
  });
});
