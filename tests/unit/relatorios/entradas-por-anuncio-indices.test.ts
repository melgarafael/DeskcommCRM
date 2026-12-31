import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * O índice tem de estar na coluna que a consulta recorta. O Google conta pelo
 * mês do consumo (`matched_at`); um índice em `created_at` não atende ao período.
 * O self-host só recebe o `baseline.sql`, então os índices têm de estar nos dois.
 */
const SUPABASE = join(process.cwd(), "supabase");
const arquivo = readdirSync(join(SUPABASE, "migrations")).find((nome) =>
  nome.endsWith("_indices_das_entradas_por_anuncio.sql"),
);

function criacoesDeIndice(sql: string): string[] {
  const semComentario = sql.replace(/--.*$/gm, "");
  return (semComentario.match(/create index if not exists[^;]*;/gi) ?? []).map((s) =>
    s.replace(/\s+/g, " ").trim(),
  );
}

describe("índices das entradas por anúncio", () => {
  const daMigration = criacoesDeIndice(readFileSync(join(SUPABASE, "migrations", arquivo!), "utf8"));
  const doBaseline = criacoesDeIndice(readFileSync(join(SUPABASE, "baseline.sql"), "utf8"));
  const consulta = readFileSync(join(process.cwd(), "lib/relatorios/cliques-de-anuncio.ts"), "utf8");

  it("o do Google está na coluna do recorte por período", () => {
    expect(consulta).toContain("g.matched_at >= $2 and g.matched_at < $3");
    expect(daMigration.filter((s) => s.includes("google_ads_click_refs"))).toEqual([
      "create index if not exists google_ads_click_refs_org_matched_idx on public.google_ads_click_refs (organization_id, matched_at desc) where matched_at is not null;",
    ]);
  });

  it("o baseline traz os mesmos índices, uma vez cada", () => {
    expect(daMigration).toHaveLength(2);
    for (const criacao of daMigration) {
      expect(doBaseline.filter((s) => s === criacao)).toHaveLength(1);
    }
  });
});
