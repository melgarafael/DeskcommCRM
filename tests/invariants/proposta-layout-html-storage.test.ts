import { beforeAll, describe, expect, it } from "vitest";
import { sql, seedGov, GOV_ORG, GOV_VIEWER, countAs } from "./gov-helpers";
import { BUCKET_LAYOUTS, MAXIMO_RECURSOS } from "@/lib/propostas/html/recursos";

beforeAll(() => {
  seedGov();
  // O stub do harness não liga RLS no storage; o Supabase real já a liga.
  sql(`alter table storage.objects enable row level security;
    insert into storage.objects (bucket_id, name) values
      ('${BUCKET_LAYOUTS}', '${GOV_ORG}/11111111-1111-4111-8111-111111111111.png'),
      ('${BUCKET_LAYOUTS}', '22222222-2222-4222-8222-222222222222/22222222-2222-4222-8222-222222222222.png');`);
});

describe("layout HTML — storage privado", () => {
  it("o baseline instala coluna HTML e bucket privado com teto de 5 MB", () => {
    expect(sql("select data_type from information_schema.columns where table_schema='public' and table_name='proposal_templates' and column_name='layout_html';")).toBe("text");
    expect(sql(`select public::text || '|' || file_size_limit::text from storage.buckets where id='${BUCKET_LAYOUTS}';`)).toBe(`false|${MAXIMO_RECURSOS}`);
  });
  it("nenhuma policy concede acesso direto ao bucket", () => {
    expect(sql(`select count(*) from pg_policies where schemaname='storage' and tablename='objects'
      and (coalesce(qual, '') || coalesce(with_check, '')) like '%${BUCKET_LAYOUTS}%';`)).toBe("0");
  });
  it("com controle positivo de existência, a sessão não lê nem o próprio arquivo nem o de outro tenant", () => {
    expect(sql(`select count(*) from storage.objects where bucket_id='${BUCKET_LAYOUTS}';`)).toBe("2");
    const ler = () => countAs(GOV_VIEWER, `select count(*) from storage.objects where bucket_id='${BUCKET_LAYOUTS}';`);
    // O stub pode negar já no GRANT; o Supabase real também aplica RLS.
    // As duas negações contam, mas um erro inesperado continua vermelho.
    if (sql("select has_table_privilege('authenticated', 'storage.objects', 'select');") === "f") {
      expect(ler).toThrow(/permission denied for table objects/);
    } else expect(ler()).toBe(0);
  });
});
