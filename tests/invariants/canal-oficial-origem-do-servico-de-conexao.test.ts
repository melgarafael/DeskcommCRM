import { describe, expect, it } from "vitest";

import { ORIGENS_DA_CONEXAO_OFICIAL } from "@/lib/channels/meta/origem-da-conexao";

import { sql } from "./gov-helpers";

/**
 * A origem `easycoexistence` (migration 9827) no banco que o CLONE recebe.
 *
 * O webhook só aceita a assinatura do serviço de conexão na sessão com esta origem. Se
 * o CHECK do baseline não a aceitar, o canal conecta, ENVIA e nunca recebe — e só no
 * self-hoster, porque o banco de quem atualiza vem da migration.
 */
function gravarOrigem(origem: string): string {
  const slug = `inv-9827-${origem}-${Date.now()}`;
  sql(`insert into public.organizations (slug, legal_name, display_name) values ('${slug}', 'inv 9827', 'inv 9827');`);
  return sql(`
    insert into public.channel_sessions
      (organization_id, webhook_secret_encrypted, provider, meta_phone_number_id, meta_connection_origin)
    select id, '\\x00'::bytea, 'meta_cloud', '${Math.floor(Math.random() * 1e12)}', '${origem}'
      from public.organizations where slug = '${slug}'
    returning meta_connection_origin;
  `);
}

describe("9827 · a origem da conexão oficial", () => {
  it.each([...ORIGENS_DA_CONEXAO_OFICIAL])("o banco aceita %s, que o código grava", (origem) => {
    expect(gravarOrigem(origem)).toContain(origem);
  });

  it("e continua recusando o que ninguém declarou", () => {
    let erro = "";
    try {
      gravarOrigem("inventada");
    } catch (e) {
      erro = String((e as { stderr?: unknown }).stderr ?? e);
    }
    expect(erro).toMatch(/channel_sessions_meta_connection_origin_check/);
  });

  it("a coluna segue reservada ao servidor", () => {
    let erro = "";
    try {
      sql(`
        begin;
        set local role authenticated;
        insert into public.channel_sessions (organization_id, webhook_secret_encrypted, waha_session_name, meta_connection_origin)
        values (gen_random_uuid(), '\\x00'::bytea, 'x', 'easycoexistence');
        rollback;
      `);
    } catch (e) {
      erro = String((e as { stderr?: unknown }).stderr ?? e);
    }
    expect(erro).toMatch(/canal_ligacao_ao_provedor_e_do_servidor/);
  });
});
