import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * COLUNA NOVA EM `catalog_products` NASCE COM `grant select` PARA A SESSÃO.
 *
 * Desde a migration 9764, `authenticated` lê `catalog_products` coluna a coluna
 * (todas menos o custo). O bloco da 9764 concede pela lista de `pg_attribute`,
 * mas só alcança o que já existe quando ele roda: coluna criada por migration
 * POSTERIOR nasce sem SELECT numa instalação nova, e a tela de Produtos quebra
 * para todo mundo. O invariante em Postgres não pega isso, porque o `test:db`
 * aplica o baseline duas vezes e a segunda aplicação da 9764 cura a coluna.
 *
 * A regra: migration posterior à 9764 que adiciona coluna em `catalog_products`
 * traz, no mesmo arquivo, `grant select (<coluna>) on public.catalog_products to
 * authenticated`. O mesmo vale para os blocos do baseline abaixo do da 9764.
 * Coluna restrita ao gestor fica sem o grant, entra em `RESTRITAS_AO_GESTOR` e na
 * lista de exclusão do bloco da 9764 (`a.attname <> all (array[...])`): o bloco
 * roda a cada `update.sh` e concede toda coluna que não estiver nessa lista.
 */

/** Colunas que a sessão NÃO lê: o servidor as lê depois de conferir o papel. */
const RESTRITAS_AO_GESTOR = new Set(["custo_cents"]);

const RAIZ = process.cwd();
const MIGRATIONS = join(RAIZ, "supabase", "migrations");

function colunasAdicionadas(sql: string): string[] {
  const colunas: string[] = [];
  const alteracoes = sql.matchAll(
    /alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?(?:"?public"?\.)?"?catalog_products"?\s([^;]*);/gi,
  );
  for (const [, corpo] of alteracoes) {
    for (const [, coluna] of corpo!.matchAll(/add\s+(?:column\s+)?(?:if\s+not\s+exists\s+)?"?([a-z_][a-z0-9_]*)"?/gi)) {
      if (!["constraint", "column"].includes(coluna!.toLowerCase())) colunas.push(coluna!.toLowerCase());
    }
  }
  return colunas;
}

function colunasConcedidas(sql: string): Set<string> {
  const concedidas = new Set<string>();
  const grants = sql.matchAll(
    /grant\s+select\s*\(([^)]*)\)\s*on\s+(?:table\s+)?(?:"?public"?\.)?"?catalog_products"?\s+to\s+[^;]*\bauthenticated\b/gi,
  );
  for (const [, lista] of grants) {
    for (const c of lista!.split(",")) concedidas.add(c.trim().replace(/"/g, "").toLowerCase());
  }
  return concedidas;
}

/** Colunas adicionadas sem grant e fora da lista de exceções. */
function semGrant(sql: string): string[] {
  const concedidas = colunasConcedidas(sql);
  return colunasAdicionadas(sql).filter((c) => !concedidas.has(c) && !RESTRITAS_AO_GESTOR.has(c));
}

/** As colunas da lista de exclusão do bloco da 9764 (`a.attname <> all (array[...])`). */
function excluidasDoGrant(sql: string): string[] {
  const lista = /a\.attname\s*<>\s*all\s*\(\s*array\s*\[([^\]]*)\]\s*\)/i.exec(sql)?.[1];
  if (lista === undefined) return [];
  return [...lista.matchAll(/'([^']+)'/g)].map(([, c]) => c!);
}

const numeroDa = (arquivo: string) => Number(/^\d{14}_(\d{4})_/.exec(arquivo)?.[1] ?? NaN);
const ARQUIVOS = readdirSync(MIGRATIONS).filter((a) => a.endsWith(".sql"));
const DA_9764 = ARQUIVOS.find((a) => a.includes("_custo_do_produto_lido_pelo_servidor.sql"));

describe("coluna nova em catalog_products tem grant select para a sessão", () => {
  it("controle: a régua acha a coluna sem grant, aceita a com grant e a restrita", () => {
    expect(semGrant("alter table public.catalog_products add column if not exists cor text;")).toEqual(["cor"]);
    expect(
      semGrant(
        "alter table public.catalog_products add column if not exists cor text, add column peso int;\n" +
          "grant select (cor, peso) on public.catalog_products to authenticated;",
      ),
    ).toEqual([]);
    expect(semGrant("alter table catalog_products add column custo_cents bigint;")).toEqual([]);
    expect(semGrant("alter table public.catalog_products add constraint x check (true);")).toEqual([]);
    expect(semGrant("alter table public.outra add column cor text;")).toEqual([]);
  });

  it("controle: a migration 9764 existe (sem ela, a cerca não teria ponto de partida)", () => {
    expect(DA_9764).toBeDefined();
  });

  it("toda migration posterior à 9764 concede SELECT à coluna nova", () => {
    const limite = numeroDa(DA_9764!);
    const achados = ARQUIVOS.filter((a) => numeroDa(a) > limite).flatMap((a) =>
      semGrant(readFileSync(join(MIGRATIONS, a), "utf8")).map((c) => `${a}: ${c}`),
    );
    expect(achados, "coluna nova em catalog_products sem `grant select (<coluna>) ... to authenticated`").toEqual([]);
  });

  it("todo bloco do baseline abaixo do da 9764 concede SELECT à coluna nova", () => {
    const baseline = readFileSync(join(RAIZ, "supabase", "baseline.sql"), "utf8");
    const marcador = /^-- ---- custo do produto lido pelo servidor \(migration \d+\) ----$/m.exec(baseline);
    expect(marcador, "bloco da 9764 não encontrado no baseline").not.toBeNull();
    expect(semGrant(baseline.slice(marcador!.index))).toEqual([]);
  });

  it("controle: a régua lê a lista de exclusão do bloco", () => {
    expect(excluidasDoGrant("and a.attname <> all (array['custo_cents', 'margem_cents']);")).toEqual([
      "custo_cents",
      "margem_cents",
    ]);
    expect(excluidasDoGrant("and a.attname <> 'custo_cents';")).toEqual([]);
  });

  // O bloco da 9764 roda a cada update.sh e concede SELECT a toda coluna fora da
  // lista: uma coluna restrita esquecida ali seria aberta na próxima atualização.
  it("toda coluna restrita ao gestor está na lista de exclusão da 9764 e do bloco do baseline", () => {
    const migration = readFileSync(join(MIGRATIONS, DA_9764!), "utf8");
    const baseline = readFileSync(join(RAIZ, "supabase", "baseline.sql"), "utf8");
    const bloco = baseline.slice(/^-- ---- custo do produto lido pelo servidor \(migration \d+\) ----$/m.exec(baseline)!.index);
    for (const [origem, sql] of [["migration 9764", migration], ["bloco do baseline", bloco]] as const) {
      const excluidas = excluidasDoGrant(sql);
      expect(excluidas.length, `${origem}: lista de exclusão não encontrada`).toBeGreaterThan(0);
      for (const coluna of RESTRITAS_AO_GESTOR) expect(excluidas, `${origem}: ${coluna}`).toContain(coluna);
    }
  });
});
