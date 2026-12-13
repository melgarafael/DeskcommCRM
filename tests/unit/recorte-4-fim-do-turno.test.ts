/**
 * Recorte 4 do #636 — os efeitos persistentes do fim do turno, fora do arquivo dele.
 *
 * ─── O que este arquivo vigia ───────────────────────────────────────────────
 *
 * 1. GREP E IDENTIDADE. Três símbolos mudaram de casa para o módulo novo não
 *    importar de volta o turno; `inbound-turn` os reexporta, e são os MESMOS
 *    objetos (`toBe`). Uma cópia de `JobSettledError` passaria em asserção de
 *    conteúdo e quebraria todo `instanceof` em silêncio.
 * 2. O TURNO CHAMA. O trecho que saiu não tinha símbolo próprio, então não há
 *    reexport a comparar: cobra-se a chamada, a ordem entre as três e o estado por
 *    VALOR.
 * 3. FRONTEIRA. Nada em `fim/` importa `inbound-turn` nem fala de prévia.
 *
 * O COMPORTAMENTO (o que fica no banco, em que ordem, e o que acontece quando uma
 * escrita falha) é de `tests/invariants/efeitos-do-fim-do-turno.test.ts`.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import * as checkpoint from "@/lib/agent-engine/agent/abertura/checkpoint";
import * as efeitos from "@/lib/agent-engine/agent/fim/efeitos-do-turno";
import * as turno from "@/lib/agent-engine/agent/inbound-turn";
import * as erro from "@/lib/agent-engine/agent/job-settled-error";

const DIR = join(process.cwd(), "lib", "agent-engine", "agent");
const ler = (nome: string): string => readFileSync(join(DIR, nome), "utf8");

describe("o caminho legado continua achando o que mudou de casa", () => {
  it("o reexport é o MESMO objeto do módulo novo", () => {
    expect(turno.JobSettledError).toBe(erro.JobSettledError);
    expect(turno.latestCheckpoint).toBe(checkpoint.latestCheckpoint);
    expect(turno.decidirSeEnfileiraOperador).toBe(efeitos.decidirSeEnfileiraOperador);
  });

  it("o nome do erro não mudou: é ele que o traço grava em `error_code`", () => {
    expect(new erro.JobSettledError("x").name).toBe("job_settled");
  });
});

describe("o turno delega o fim", () => {
  const fonte = ler("inbound-turn.ts");

  it("grava os efeitos ANTES de decidir o destino do job", () => {
    const gravar = fonte.indexOf("await gravarEfeitosDoFimDoTurno({");
    const cancelar = fonte.indexOf("await cancelarJobPorVetoPermanente(pool, {");
    const devolver = fonte.indexOf("await devolverJobPeloTetoDoDia(pool, {");
    const traco = fonte.indexOf("input.tracoDoTurno.desfecho.messagesSent = outcomes.length;");
    expect(gravar).toBeGreaterThan(-1);
    expect(cancelar).toBeGreaterThan(gravar);
    expect(devolver).toBeGreaterThan(cancelar);
    expect(traco, "o traço só é preenchido por quem conclui").toBeGreaterThan(devolver);
  });

  it("as prévias já saíram quando os efeitos são gravados", () => {
    const antes = fonte.slice(0, fonte.indexOf("await gravarEfeitosDoFimDoTurno({"));
    expect(antes.trimEnd().slice(-700)).toMatch(
      /if \(preview\) \{\s*preview\.result\.checkpoint = content;\s*avisarSemCandidato\(preview\);\s*return;\s*\}/,
    );
  });
});

describe("fronteira", () => {
  const arquivos = readdirSync(join(DIR, "fim")).filter((f) => f.endsWith(".ts"));

  it("a varredura enxerga o módulo", () => {
    expect(arquivos).toEqual(expect.arrayContaining(["desfecho-do-job.ts", "efeitos-do-turno.ts"]));
  });

  it.each([...arquivos.map((f) => join("fim", f)), "job-settled-error.ts"])(
    "%s não importa o turno de volta nem conhece a prévia",
    (arquivo) => {
      const fonte = ler(arquivo);
      expect(fonte).not.toMatch(/from ["'][^"']*inbound-turn["']/);
      expect(fonte).not.toMatch(/\bpreview\b/);
    },
  );
});
