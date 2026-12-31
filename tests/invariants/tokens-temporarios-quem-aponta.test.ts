/**
 * A poda dos tokens temporários (#7415) contra o banco que o `baseline.sql` instala.
 *
 * Quase toda chave estrangeira para `api_tokens` é `on delete set null`: uma tabela
 * nova fora da lista da poda perderia, sem erro, quem fez o quê.
 */
import { describe, expect, it, vi } from "vitest";

import { QUEM_APONTA_PARA_O_TOKEN } from "@/app/api/v1/cron/data-retention/tokens-temporarios";
import { buildEphemeralPrefix } from "@/lib/ai/runtime/mcp_token";
import { PADRAO_DO_TOKEN_TEMPORARIO } from "@/lib/ai/runtime/prefixo-do-token-temporario";

import { sql } from "./psql-transporte";

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

describe("tokens temporários do agente no banco", () => {
  it("a poda conhece todas as chaves estrangeiras que apontam para api_tokens", () => {
    // O módulo opcional entra e sai na mesma transação: sem ele a chave não existe, e
    // o resultado dependeria de outro teste tê-lo instalado antes.
    const saida = sql(
      `begin;
       select public.fn_trabalhadores_provisionar();
       select 'chaves=' || string_agg(c.conrelid::regclass::text || '.' || a.attname, ',')
         from pg_constraint c
         join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any (c.conkey)
        where c.contype = 'f' and c.confrelid = 'public.api_tokens'::regclass;
       rollback;`,
    );
    const noBanco = saida.split("\n").find((l) => l.startsWith("chaves="))?.slice("chaves=".length) ?? "";
    const daPoda = QUEM_APONTA_PARA_O_TOKEN.map((q) => `${q.tabela}.${q.coluna}`);
    expect(noBanco.trim().replaceAll("public.", "").split(",").sort()).toEqual([...daPoda].sort());
  });

  it("o padrão casa o prefixo do temporário e não casa o de pessoa", () => {
    const casa = (prefixo: string) => sql(`select '${prefixo}' like '${PADRAO_DO_TOKEN_TEMPORARIO}';`).trim();
    expect(casa(buildEphemeralPrefix("9f3c1a2b-0000-4000-8000-000000000000"))).toBe("t");
    expect(casa("dsk_4f8a21c7")).toBe("f");
  });
});
