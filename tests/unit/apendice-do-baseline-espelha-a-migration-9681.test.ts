/**
 * O APÊNDICE DA 9681 NO BASELINE É ESPELHO EXATO DA MIGRATION — e isto é cerca, não prosa.
 *
 * O molde é `apendice-do-baseline-espelha-a-migration.test.ts`, que é fixo na 0611. Este é o
 * da 9681 (a identidade do clique: IP e navegador com prazo de 90 dias e saída na LGPD, #5391
 * fatia 4b).
 *
 * ─── O defeito que ela fecha ────────────────────────────────────────────────
 *
 * O kit self-host aplica SÓ o `baseline.sql`; a migration é a fonte para quem usa o Supabase
 * CLI. `pnpm test:db` também aplica só o baseline, então nenhum teste de banco enxerga a
 * migration.
 *
 * O gate `apendice-do-baseline-nao-diverge-da-cadeia` compara o corpo das FUNÇÕES e nada mais.
 * Ficam de fora o backfill ([5/5], que cura o resíduo de quem já está anonimizado), os índices,
 * os gatilhos, os revokes e as colunas. Sabotar SÓ o apêndice, tirando do backfill o
 * `c.is_anonymized is true`, a igualdade de organização ou o `case` do `query_raw`, deixava
 * tudo verde: o invariante da 9681 executa o backfill lendo o texto da MIGRATION, não o do
 * baseline. Quem recebe o baseline recebe o backfill sabotado, e todo teste passa.
 *
 * As duas peças se editam juntas e é nessa hora que divergem: o apêndice é derivado, e quem
 * corrige a migration depois de gerá-lo esquece de refazê-lo.
 *
 * ─── O que ela mede ─────────────────────────────────────────────────────────
 *
 *   1. o corpo da migration (de `-- [1/5]` ao fim) aparece no baseline sem uma única
 *      diferença, e uma vez só;
 *   2. o SQL que o apêndice executa é o da migration, nem a mais nem a menos. É o outro
 *      sentido da inclusão: um comando acrescentado só ao apêndice (um `update`, um `grant`)
 *      não altera o corpo da migration e passaria na medida 1.
 *
 * O apêndice leva um cabeçalho curto que a migration não tem (a migration leva o dela, com o
 * manifest); a medida 1 parte de `-- [1/5]` por isso, e a 2 ignora comentário.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const RAIZ = join(__dirname, "..", "..");
const MIGRATION = join(
  RAIZ,
  "supabase",
  "migrations",
  "20261210112154_9681_identidade_do_clique.sql",
);
const BASELINE = join(RAIZ, "supabase", "baseline.sql");
/** Onde o corpo executável da migration começa; antes dele só há o cabeçalho narrativo. */
const INICIO_DO_CORPO = "-- [1/5]";
/** O cabeçalho do apêndice no baseline. */
const MARCA_DO_APENDICE = "-- ---- identidade do clique:";

/** O fim de linha não é SQL: um checkout com CRLF não pode mudar a cor da cerca. */
const ler = (caminho: string): string => readFileSync(caminho, "utf8").replace(/\r\n/g, "\n");

/** O apêndice: do cabeçalho dele até o cabeçalho do apêndice seguinte. */
function apendiceDe(baseline: string): string {
  const inicio = baseline.indexOf(MARCA_DO_APENDICE);
  if (inicio === -1)
    throw new Error(`O baseline não tem o apêndice da 9681 ("${MARCA_DO_APENDICE}").`);
  const fim = baseline.indexOf("\n-- ---- ", inicio + MARCA_DO_APENDICE.length);
  return baseline.slice(inicio, fim === -1 ? undefined : fim + 1);
}

/**
 * O que o Postgres executa: sem comentário e sem a forma do espaço.
 *
 * A varredura de `--` não distingue comentário de hífen duplo dentro de texto literal. Esses
 * dois arquivos só têm comentário de linha inteira, e errar aqui produziria um falso
 * VERMELHO só se a divergência estivesse depois do hífen; a medida 1 pega o resto.
 */
const executavel = (sql: string): string =>
  sql
    .replace(/--[^\n]*/g, "")
    .replace(/\s+/g, " ")
    .trim();

/** A primeira linha em que o corpo da migration deixa de ser o do apêndice, dita com o que cada lado tem. */
function primeiraDivergencia(corpo: string, apendice: string): string {
  const linhasDoCorpo = corpo.split("\n");
  const linhasDoApendice = apendice.split("\n");
  const inicio = linhasDoApendice.indexOf(linhasDoCorpo[0] ?? "");
  if (inicio === -1) {
    return `o apêndice nem chega à linha de partida do corpo (${linhasDoCorpo[0] ?? ""})`;
  }
  for (let i = 0; i < linhasDoCorpo.length; i += 1) {
    const daMigration = linhasDoCorpo[i] ?? "";
    const doApendice = linhasDoApendice[inicio + i];
    if (daMigration !== doApendice) {
      const natureza = /^\s*--/.test(daMigration) ? "comentário" : "SQL";
      return (
        `linha ${i + 1} do corpo (${natureza}):\n` +
        `  migration: ${daMigration}\n` +
        `  apêndice:  ${doApendice ?? "(o apêndice acabou antes)"}`
      );
    }
  }
  return "o corpo cabe inteiro, mas o apêndice acaba antes do fim dele";
}

describe("o apêndice do baseline espelha a migration da identidade do clique (9681)", () => {
  it("controle: os dois arquivos existem, o corpo parte de '-- [1/5]' e o apêndice está uma vez no baseline", () => {
    // Sem isto, um caminho errado deixaria a cerca verde sobre dois arquivos que ela não leu, e um
    // `indexOf` que volta -1 faria o corte comparar o último caractere da migration.
    expect(existsSync(MIGRATION), "a migration 9681 não está onde a cerca a procura").toBe(true);
    expect(existsSync(BASELINE), "o baseline não está onde a cerca o procura").toBe(true);
    const migration = ler(MIGRATION);
    const baseline = ler(BASELINE);
    expect(migration.length).toBeGreaterThan(1000);
    expect(baseline.length).toBeGreaterThan(1000);
    expect(
      migration.split(INICIO_DO_CORPO).length - 1,
      `"${INICIO_DO_CORPO}" tem de aparecer uma vez na migration: é o ponto onde o corpo começa`,
    ).toBe(1);
    expect(
      baseline.split(MARCA_DO_APENDICE).length - 1,
      "o apêndice da 9681 tem de estar UMA vez no baseline",
    ).toBe(1);
    // o corpo vai até o backfill, o último comando: a fatia cobre a migration inteira
    expect(migration.slice(migration.indexOf(INICIO_DO_CORPO))).toContain("-- [5/5]");
  });

  it("⭐ o corpo da migration (de '-- [1/5]' ao fim) aparece no baseline sem uma única diferença, uma vez só", () => {
    const migration = ler(MIGRATION);
    const baseline = ler(BASELINE);
    const corpo = `${migration.slice(migration.indexOf(INICIO_DO_CORPO)).replace(/\n+$/, "")}\n`;
    const ocorrencias = baseline.split(corpo).length - 1;
    if (ocorrencias === 1) return;
    throw new Error(
      ocorrencias === 0
        ? "O apêndice da 9681 no baseline divergiu da migration a partir da " +
            `${primeiraDivergencia(corpo, apendiceDe(baseline))}\n` +
            "O apêndice é derivado: refaça-o a partir da migration (ou o contrário, se foi a migration que " +
            "ficou para trás) e confira os dois. Não edite só um deles."
        : `O corpo da migration está ${ocorrencias} vezes no baseline: o apêndice foi aplicado em duplicata.`,
    );
  });

  it("o SQL que o apêndice executa é o da migration, nem a mais nem a menos", () => {
    const migration = ler(MIGRATION);
    const apendice = apendiceDe(ler(BASELINE));
    // Um comando acrescentado só ao apêndice não toca o corpo da migration e passaria na medida
    // anterior. O baseline é o que chega ao cliente: SQL a mais nele é produto diferente do que
    // a migration diz entregar.
    expect(
      executavel(apendice),
      "o SQL do apêndice difere do da migration: há comando a mais ou a menos de um dos lados",
    ).toBe(executavel(migration));
  });
});
