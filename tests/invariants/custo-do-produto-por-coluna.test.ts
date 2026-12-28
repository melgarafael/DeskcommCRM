import { beforeAll, describe, expect, it } from "vitest";

import { countAs, lastLine, sql, writeCountAs } from "./gov-helpers";

/**
 * O CUSTO DO PRODUTO NÃO SAI DO BANCO PARA A SESSÃO (migration 9764).
 *
 * A RLS de `catalog_products` decide linha; o custo é coluna. Com o JWT de
 * qualquer membro, o PostgREST roda como `authenticated` — então a régua
 * "gestor ou acima vê o custo" só vale se `authenticated` não tiver SELECT em
 * `custo_cents`. O servidor lê o custo como `service_role`, depois de conferir
 * o papel (`lib/catalogo/custo-do-produto.ts`).
 */

const ORG = "c0976400-0000-4000-8000-000000000001";
const AGENT = "c0976400-1111-4000-8000-000000000001";
const MANAGER = "c0976400-1111-4000-8000-000000000002";
const PRODUTO = "c0976400-2222-4000-8000-000000000001";
const CUSTO = 410000;

function selecionarComo(usuario: string, consulta: string): string {
  return sql(`
    set role authenticated;
    select set_config('request.jwt.claims', '{"sub":"${usuario}"}', false);
    ${consulta}
  `);
}

beforeAll(() => {
  sql(`
    insert into auth.users(id,email) values
      ('${AGENT}','custo-atendente@invariant.test'),
      ('${MANAGER}','custo-gestor@invariant.test');
    insert into organizations(id,slug,legal_name,display_name) values
      ('${ORG}','custo-9764','Custo sintético','Custo');
    insert into user_organizations(user_id,organization_id,role,accepted_at) values
      ('${AGENT}','${ORG}','agent',now()),
      ('${MANAGER}','${ORG}','manager',now());
    insert into catalog_products(id,organization_id,codigo,nome,preco_cents,custo_cents) values
      ('${PRODUTO}','${ORG}','CUSTO-9764','Produto sintético',549900,${CUSTO});
  `);
});

describe("custo do produto: privilégio por coluna", () => {
  it.each([["agent", AGENT], ["manager", MANAGER]])(
    "com o JWT de %s, select de custo_cents direto é recusado pelo banco",
    (_papel, usuario) => {
      expect(() => selecionarComo(usuario, `select custo_cents from catalog_products where id='${PRODUTO}';`)).toThrow(
        /permission denied/,
      );
      // `select *` também alcança a coluna, e também é recusado.
      expect(() => selecionarComo(usuario, `select * from catalog_products where id='${PRODUTO}';`)).toThrow(
        /permission denied/,
      );
    },
  );

  it("o resto da linha segue legível para o membro (a RLS decide a linha)", () => {
    expect(countAs(AGENT, `select count(*) from catalog_products where id='${PRODUTO}' and preco_cents=549900`)).toBe(1);
  });

  // Cobre coluna futura: uma coluna criada depois do bloco da 9764 numa
  // instalação nova nasceria sem SELECT, e a tela de Produtos quebraria.
  it("toda coluna MENOS custo_cents tem SELECT para authenticated", () => {
    const linhas = sql(`
      select a.attname || '=' || has_column_privilege('authenticated', 'public.catalog_products', a.attname, 'SELECT')
        from pg_attribute a
       where a.attrelid = 'public.catalog_products'::regclass and a.attnum > 0 and not a.attisdropped
       order by a.attnum;
    `).split("\n");
    expect(linhas.length).toBeGreaterThan(15);
    expect(linhas).toContain("custo_cents=false");
    expect(linhas.filter((l) => l !== "custo_cents=false" && !l.endsWith("=true"))).toEqual([]);
  });

  it("a via do servidor (service_role, filtro de organização) devolve o custo", () => {
    const out = sql(`
      set role service_role;
      select custo_cents from catalog_products where organization_id='${ORG}' and id='${PRODUTO}';
    `);
    expect(lastLine(out)).toBe(String(CUSTO));
  });

  it("atendente não grava custo; gestor grava sem precisar ler a coluna", () => {
    const gravar = (valor: number) =>
      `update catalog_products set custo_cents=${valor} where organization_id='${ORG}' and id='${PRODUTO}'`;
    expect(writeCountAs(AGENT, gravar(1))).toBe(0);
    expect(writeCountAs(MANAGER, gravar(420000))).toBe(1);
    expect(lastLine(sql(`select custo_cents from catalog_products where id='${PRODUTO}';`))).toBe("420000");
  });

  // A importação por planilha grava por upsert (ON CONFLICT ... DO UPDATE), e ler
  // `excluded.custo_cents` exige SELECT na coluna. Por isso a rota grava o upsert
  // pelo cliente de serviço (app/api/v1/products/import/route.ts).
  it("upsert com custo: a sessão é recusada, o servidor grava", () => {
    const upsert = (custo: number) => `insert into catalog_products(organization_id,codigo,nome,preco_cents,custo_cents)
      values('${ORG}','CUSTO-9764','Produto sintético',549900,${custo})
      on conflict (organization_id,codigo) do update
        set nome=excluded.nome, preco_cents=excluded.preco_cents, custo_cents=excluded.custo_cents`;
    expect(() => selecionarComo(MANAGER, `${upsert(1)};`)).toThrow(/permission denied/);
    sql(`set role service_role; ${upsert(430000)};`);
    expect(lastLine(sql(`select custo_cents from catalog_products where id='${PRODUTO}';`))).toBe("430000");
  });
});
