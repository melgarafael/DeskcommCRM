/**
 * #5149 — cerca estrutural do catálogo datado.
 *
 * A função pura é medida em `catalogo-item-datado-periodo.test.ts` (projeto
 * produto). Esta cerca lê o repositório e garante que as peças que fazem o
 * item datado chegar ao agente existem e estão ligadas: colunas na migration
 * (e no baseline), aceite no schema da API, a tool de leitura registrada com
 * `periodo` obrigatório no vocabulário fechado e o período resolvido em código
 * no fuso da organização. No head, os arquivos da fatia não existem — a cerca
 * fica vermelha.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const RAIZ = process.cwd();
const ler = (relativo: string): string => readFileSync(join(RAIZ, relativo), "utf-8");

describe("catálogo datado (#5149) — contrato estrutural", () => {
  it("migration 9736 cria inicio_em e fim_em em catalog_products, e o baseline espelha", () => {
    const migration = join(RAIZ, "supabase/migrations/20261217020511_9736_catalogo_item_datado.sql");
    expect(existsSync(migration)).toBe(true);
    const sql = readFileSync(migration, "utf-8");
    expect(sql).toMatch(/alter table public\.catalog_products/i);
    expect(sql).toMatch(/add column if not exists inicio_em timestamptz/i);
    expect(sql).toMatch(/add column if not exists fim_em timestamptz/i);
    expect(sql).toMatch(/fim_em >= inicio_em/i);
    expect(sql).toMatch(
      /create index if not exists idx_catalog_products_org_inicio_ativo\s+on public\.catalog_products/i,
    );

    const baseline = ler("supabase/baseline.sql");
    expect(baseline).toMatch(/add column if not exists inicio_em timestamptz/i);
    expect(baseline).toMatch(/add column if not exists fim_em timestamptz/i);
  });

  it("o schema da API aceita as duas datas e a releitura das colunas as traz", () => {
    const schema = ler("lib/schemas/produtos.ts");
    expect(schema).toMatch(/inicio_em:\s*z\.string\(\)\.datetime/);
    expect(schema).toMatch(/fim_em:\s*z\.string\(\)\.datetime/);
    expect(schema).toMatch(/COLUNAS_DO_PRODUTO[\s\S]*?inicio_em, fim_em/);
  });

  it("a função de período é pura, fecha o vocabulário e resolve no fuso", () => {
    const periodo = ler("lib/catalogo/periodo.ts");
    expect(periodo).toMatch(/export function resolverPeriodoDoCatalogo/);
    for (const palavra of [
      '"hoje"',
      '"amanha"',
      '"fim_de_semana"',
      '"esta_semana"',
      '"este_mes"',
    ]) {
      expect(periodo).toContain(palavra);
    }
    expect(periodo).toMatch(/partesNoFuso|instanteDe/);
  });

  it("crm_list_dated_items é leitura, exige periodo do vocabulário fechado e ordena por data", () => {
    const comercio = ler("lib/mcp/tools/comercio.ts");
    expect(comercio).toMatch(/crmListDatedItems/);
    expect(comercio).toMatch(/name:\s*"crm_list_dated_items"/);
    expect(comercio).toMatch(/category:\s*"read"/);
    expect(comercio).toMatch(/z\s*\.enum\(PERIODOS_DO_CATALOGO\)/);
    expect(comercio).toMatch(/\.order\("inicio_em"/);
    // O fuso da organização vem de `organizations.timezone` lido no handler
    // (#5149): o núcleo não importa `lib/propostas/data-no-fuso`, usa a mesma
    // regra de `lib/tempo/fusos`.
    expect(comercio).toMatch(/select\("locale, timezone"\)/);
    expect(comercio).toMatch(/fusoUtilizavel/);
    expect(comercio).toMatch(/rotuloDeItemDatado/);

    const registro = ler("lib/mcp/tools/index.ts");
    expect(registro).toMatch(/crmListDatedItems/);

    const catalogo = ler("lib/mcp/tools/catalogo/comercio.ts");
    expect(catalogo).toContain('name: "crm_list_dated_items"');
  });
});
