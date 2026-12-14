/**
 * Recorte 6 do #636 — as marcas do turno num objeto, fora dos `let` da função.
 *
 * ─── O que este arquivo vigia ───────────────────────────────────────────────
 *
 * 1. O COMEÇO. Todo turno nasce sem marca, e cada um com o próprio objeto: um
 *    objeto de módulo vazaria a marca de um cliente para o turno do próximo.
 * 2. OBJETO VIVO. O turno só usa o estado campo a campo (`estadoDoTurno.x`).
 *    Desestruturar, espalhar ou apelidar o objeto congela ou esconde a marca, e a
 *    ferramenta que nasceu antes do valor passaria a ler o vazio.
 * 3. FRONTEIRA. O módulo do estado não importa o turno de volta.
 *
 * O COMPORTAMENTO (o que cada marca muda para o cliente e no banco) é de
 * `tests/invariants/efeitos-do-fim-do-turno.test.ts`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

import { criarEstadoDoTurno } from "@/lib/agent-engine/agent/estado/estado-do-turno";

const DIR = join(process.cwd(), "lib", "agent-engine", "agent");
const ler = (nome: string): string => readFileSync(join(DIR, nome), "utf8");

/** Os usos de `estadoDoTurno` que não são a declaração nem `estadoDoTurno.<campo>`. */
function usosInteiros(fonte: string): { total: number; inteiros: string[] } {
  const arquivo = ts.createSourceFile("turno.ts", fonte, ts.ScriptTarget.Latest, true);
  const inteiros: string[] = [];
  let total = 0;
  const visitar = (no: ts.Node): void => {
    if (ts.isIdentifier(no) && no.text === "estadoDoTurno") {
      total += 1;
      const pai = no.parent;
      const declaracao = ts.isVariableDeclaration(pai) && pai.name === no;
      const campo = ts.isPropertyAccessExpression(pai) && pai.expression === no;
      if (!declaracao && !campo) inteiros.push(pai.getText(arquivo));
    }
    ts.forEachChild(no, visitar);
  };
  visitar(arquivo);
  return { total, inteiros };
}

describe("o começo do turno", () => {
  it("nasce sem marca nenhuma", () => {
    expect(criarEstadoDoTurno()).toEqual({
      vetosComerciaisSemPendencia: 0,
      confirmedStage: null,
      followupAgendadoNesteTurno: false,
      caseAwaitingLead: null,
      openedCaseThisTurn: false,
    });
  });

  it("cada turno tem o próprio objeto", () => {
    const um = criarEstadoDoTurno();
    um.followupAgendadoNesteTurno = true;
    expect(criarEstadoDoTurno().followupAgendadoNesteTurno).toBe(false);
  });
});

describe("o turno usa o objeto vivo", () => {
  it("cria o estado uma vez, dentro da função do turno", () => {
    const fonte = ler("inbound-turn.ts");
    expect(fonte.split("criarEstadoDoTurno()").length - 1).toBe(1);
    expect(fonte.indexOf("criarEstadoDoTurno()")).toBeGreaterThan(
      fonte.indexOf("async function executarTurnoDoAgente("),
    );
  });

  it("só lê e escreve campo a campo", () => {
    const { total, inteiros } = usosInteiros(ler("inbound-turn.ts"));
    expect(total, "a varredura enxerga os usos").toBeGreaterThan(4);
    expect(inteiros).toEqual([]);
  });

  it.each([
    "const { confirmedStage } = estadoDoTurno;",
    "const foto = { ...estadoDoTurno };",
    "const apelido = estadoDoTurno;",
  ])("a varredura acusa: %s", (trecho) => {
    expect(usosInteiros(trecho).inteiros).toHaveLength(1);
  });
});

describe("fronteira", () => {
  it("o módulo do estado não importa o turno de volta", () => {
    expect(ler(join("estado", "estado-do-turno.ts"))).not.toMatch(
      /from ["'][^"']*inbound-turn["']/,
    );
  });
});
