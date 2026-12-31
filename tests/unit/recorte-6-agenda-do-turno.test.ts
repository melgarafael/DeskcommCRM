/**
 * Recorte 6 do #636 — o que o turno sabe da agenda, num objeto por turno.
 *
 * ─── O que este arquivo vigia ───────────────────────────────────────────────
 *
 * 1. QUANDO O TURNO AVISA. `chamou()` antes de a ferramenta rodar, `colher()` quando ela
 *    volta: no mesmo passo, o envio pode perguntar entre os dois.
 * 2. QUANDO O TURNO PERGUNTA. A marca antes de esperar os compromissos, os horários depois,
 *    e sempre na hora do envio. Guardar a resposta numa variável congela a agenda.
 * 3. UM POR TURNO. Um objeto de módulo levaria o horário de um cliente ao turno do próximo.
 * 4. FRONTEIRA. O módulo não importa o turno de volta.
 *
 * O COMPORTAMENTO (o que sai e o que é barrado) é de
 * `tests/invariants/agenda-no-turno.test.ts`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const DIR = join(process.cwd(), "lib", "agent-engine", "agent");
const ler = (nome: string): string => readFileSync(join(DIR, nome), "utf8");
const fonte = ler("inbound-turn.ts");
const turno = fonte.slice(fonte.indexOf("async function executarTurnoDoAgente("));
const vezes = (trecho: string): number => turno.split(trecho).length - 1;

describe("o turno avisa e pergunta na hora certa", () => {
  it("cria o objeto uma vez, dentro da função do turno", () => {
    expect(fonte.split("criarAgendaDoTurno({").length - 1).toBe(1);
    expect(vezes("criarAgendaDoTurno({")).toBe(1);
  });

  it("a ferramenta avisa antes de rodar e quando volta", () => {
    expect(turno).toMatch(
      /agendaDoTurno\.chamou\(\);\s*const resultado = await executeOriginal\(\.\.\.args\);\s*agendaDoTurno\.colher\(resultado\);/,
    );
    expect(vezes("agendaDoTurno.chamou()")).toBe(1);
    expect(vezes("agendaDoTurno.colher(")).toBe(1);
  });

  it("o envio lê a marca, espera os compromissos e só então lê os horários", () => {
    expect(turno).toMatch(
      /toolCalledThisTurn: agendaDoTurno\.foiChamada\(\),\s*\},\s*horariosDaAgenda: \(await agendaDoTurno\.compromissosLidos, agendaDoTurno\.paraOEnvio\(\)\),/,
    );
  });

  it("só o envio e a prévia perguntam, sem guardar a resposta", () => {
    expect(vezes("agendaDoTurno.paraOEnvio()")).toBe(2);
    expect(turno).not.toMatch(/(?:const|let) [^=;\n]+= (?:await )?agendaDoTurno\b/);
  });
});

describe("fronteira", () => {
  it("o módulo não importa o turno de volta", () => {
    expect(ler(join("estado", "agenda-do-turno.ts"))).not.toMatch(/from ["'][^"']*inbound-turn["']/);
  });
});
