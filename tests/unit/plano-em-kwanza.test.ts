import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { MOEDAS } from "@/lib/cobranca/vocabulario";
import { formatCents } from "@/lib/money";
import { novoPlanoSchema } from "@/lib/schemas/cobranca-plano";

/**
 * O PLANO ACEITA KWANZA (AOA) — E AS TRÊS MOEDAS DE ANTES CONTINUAM VALENDO (#5429).
 *
 * O defeito medido antes do conserto: `MOEDAS` era `["BRL","USD","EUR"]` e o
 * CHECK de `cobranca_planos.moeda` repetia a mesma lista, então uma revenda em
 * Angola não cadastrava o plano na moeda em que anuncia o preço — a recusa
 * acontecia no zod da rota e, se ele deixasse passar, no `23514` do banco.
 *
 * A moeda entra pela MESMA porta que USD/EUR usaram na 9332: lista do
 * vocabulário (que alimenta o zod e o `<select>` da tela), CHECK do banco por
 * migration nova e o espelho no bloco único do baseline. O preço não ganha
 * régua paralela: AOA tem duas unidades menores (cêntimo) no ISO 4217/CLDR,
 * então `preco_cents` continua ×100 e quem escreve é `formatCents`, que deriva
 * as casas do próprio `Intl` — «150 000,00 Kz».
 *
 * ⚠️ ESTE ARQUIVO REPROVA SE O CHECK VOLTAR AO VOCABULÁRIO ANTIGO. É o gate
 * contra o modo de falha silencioso: com AOA só no TypeScript, a tela oferece
 * a moeda e o INSERT morre em `23514` no caminho menos exercitado.
 */

const RAIZ = join(process.cwd());
const MIGRATION = "supabase/migrations/20261202144004_9625_cobranca_planos_moeda_kwanza.sql";

/** Os valores de um `check (moeda = any (array[...]))`, na ordem do SQL. */
function valoresDoCheck(sql: string): string[] {
  const arrays = [...sql.matchAll(/check \(moeda = any \(array\[([^\]]*)\]\)\)/g)];
  expect(arrays.length, "nenhum `check (moeda = any (array[...]))` no texto").toBeGreaterThan(0);
  const ultimo = arrays[arrays.length - 1]![1]!;
  return [...ultimo.matchAll(/'([A-Z]{3})'/g)].map((m) => m[1]!);
}

/** Toda definição do CHECK `cobranca_planos_moeda_check` no baseline, em ordem. */
function blocosDoCheckNoBaseline(baseline: string): string[] {
  return [...baseline.matchAll(/add constraint cobranca_planos_moeda_check\s+check \(([^;]*)\);/g)].map(
    (m) => m[1]!,
  );
}

describe("o vocabulário do plano aceita kwanza sem perder as moedas de antes", () => {
  it("MOEDAS tem AOA e continua com BRL, USD e EUR", () => {
    expect(MOEDAS).toContain("AOA");
    expect(MOEDAS).toContain("BRL");
    expect(MOEDAS).toContain("USD");
    expect(MOEDAS).toContain("EUR");
    // A ordem importa para a tela: as três de sempre primeiro, a nova no fim.
    expect(MOEDAS).toEqual(["BRL", "USD", "EUR", "AOA"]);
  });

  it("o zod da rota cria plano em AOA e segue recusando moeda fora do vocabulário", () => {
    const base = { nome: "Essencial", preco_cents: 15_000_000, intervalo: "mes" as const, trial_dias: 7 };

    expect(novoPlanoSchema.safeParse({ ...base, moeda: "AOA" }).success).toBe(true);
    // Controle positivo das antigas: a ampliação não é uma troca de lista.
    for (const moeda of ["BRL", "USD", "EUR"] as const) {
      expect(novoPlanoSchema.safeParse({ ...base, moeda }).success, moeda).toBe(true);
    }
    expect(novoPlanoSchema.safeParse({ ...base, moeda: "XYZ" }).success).toBe(false);
    // Sem moeda continua caindo no padrão (BRL), como antes.
    expect(novoPlanoSchema.safeParse(base).success).toBe(true);
  });
});

describe("o CHECK do banco acompanha o vocabulário — migration e baseline", () => {
  it("a migration 9625 amplia o CHECK para AOA e mantém as outras três", () => {
    const sql = readFileSync(join(RAIZ, MIGRATION), "utf8");
    expect(valoresDoCheck(sql)).toEqual(["BRL", "USD", "EUR", "AOA"]);
  });

  it("o baseline traz o MESMO vocabulário, num bloco só (sem reconstruir a constraint em série)", () => {
    const baseline = readFileSync(join(RAIZ, "supabase", "baseline.sql"), "utf8");
    const blocos = blocosDoCheckNoBaseline(baseline);

    expect(blocos.length, "cobranca_planos_moeda_check reconstruída em mais de um bloco").toBe(1);
    expect([...blocos[0]!.matchAll(/'([A-Z]{3})'/g)].map((m) => m[1]!)).toEqual([
      "BRL",
      "USD",
      "EUR",
      "AOA",
    ]);
  });

  it("o número da migration é único e ela se descreve no cabeçalho (sem linha no MANIFEST)", () => {
    const arquivos = readdirSync(join(RAIZ, "supabase", "migrations")).filter((f) => f.endsWith(".sql"));
    // O nome é `<timestamp de 14 dígitos>_<NNNN>_slug.sql` — o NNNN é o número.
    const nome = MIGRATION.split("/").pop()!;
    const numero = /^(\d{4,5})_/.exec(nome.replace(/^\d{14}_/, ""))?.[1];
    expect(numero, "migration sem número").toBeDefined();

    const comMesmoNumero = arquivos.filter((f) => f.replace(/^\d{14}_/, "").startsWith(`${numero}_`));
    expect(comMesmoNumero, `número ${numero} colidindo com outra migration`).toEqual([MIGRATION.split("/").pop()]);

    const sql = readFileSync(join(RAIZ, MIGRATION), "utf8");
    expect(/^-- manifest: \S/m.test(sql), "cabeçalho `-- manifest:` vazio ou ausente").toBe(true);
  });
});

describe("o preço do plano em kwanza sai na convenção de Angola", () => {
  const semEspacoFino = (s: string) => s.replace(/[\u00a0\u202f]/g, " ");

  it("AOA escreve o símbolo Kz e a vírgula decimal, com as duas casas do cêntimo", () => {
    // 150 000 kwanzas = 15 000 000 de cêntimos (mesma régua ×100 de BRL/USD).
    expect(semEspacoFino(formatCents(15_000_000, "AOA"))).toBe("150 000,00 Kz");
    expect(semEspacoFino(formatCents(24_990, "AOA"))).toBe("249,90 Kz");
  });

  it("as moedas antigas não mudaram de formato", () => {
    expect(semEspacoFino(formatCents(24_990, "BRL"))).toBe("R$ 249,90");
    expect(semEspacoFino(formatCents(24_990, "USD"))).toBe("$249.90");
    expect(semEspacoFino(formatCents(24_990, "EUR"))).toBe("249,90 €");
  });
});
