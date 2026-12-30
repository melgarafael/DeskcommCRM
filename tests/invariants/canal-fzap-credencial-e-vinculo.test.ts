import { beforeAll, describe, expect, it } from "vitest";

import { GOV_ADMIN, GOV_ORG, lastLine, seedGov, sql, writeCountAs } from "./gov-helpers";
import { motivoDoErro } from "./psql-transporte";

const FZAP = "f9843000-0000-4000-8000-000000000001";
const FZAP_B = "f9843000-0000-4000-8000-000000000002";
const ORG_B = "f9843000-0000-4000-8000-0000000000b1";
const RECUSA = "canal_ligacao_ao_provedor_e_do_servidor";

const linhaValida = `
  insert into public.channel_sessions
    (id, organization_id, provider, fzap_instance_id, fzap_token_encrypted, fzap_base_url,
     fzap_webhook_id, webhook_secret_encrypted, webhook_path_token, phone_number, display_name)
  values ('${FZAP}', '${GOV_ORG}', 'fzap', 'inst-1', '\\x01'::bytea, 'https://fzap.example.com',
          'wh-1', '\\x00'::bytea, 'tok-fzap-9843', '+5511999990001', 'FZAP teste');`;

function erroDe(fn: () => unknown): string | null {
  try {
    fn();
    return null;
  } catch (err) {
    return motivoDoErro(err);
  }
}

function tentarInsert(provider: string, extra = ""): string {
  const [coluna, valor] = extra ? extra.split(/=(.*)/s, 2) : ["", ""];
  const colunas = ["organization_id", "provider", "webhook_secret_encrypted", coluna]
    .filter(Boolean)
    .join(", ");
  const valores = [`'${GOV_ORG}'`, `'${provider}'`, `'\\x00'::bytea`, valor]
    .filter((v, i) => i < 3 || Boolean(coluna))
    .join(", ");
  return lastLine(
    sql(`
      create function pg_temp.tentar() returns text language plpgsql as $f$
      declare restricao text;
      begin
        insert into public.channel_sessions (${colunas})
        values (${valores});
        return 'aceito';
      exception
        when unique_violation then
          get stacked diagnostics restricao = constraint_name;
          return restricao;
        when check_violation then
          return 'check_violation';
      end $f$;
      select pg_temp.tentar();
    `),
  );
}

beforeAll(() => {
  seedGov();
  sql(`
    insert into public.organizations (id, slug, legal_name, display_name)
      values ('${ORG_B}', 'fzap-9843-b', 'FZAP 9843 B', 'FZAP 9843 B') on conflict do nothing;
    do $b$ begin
      insert into public.channel_sessions
        (id, organization_id, provider, fzap_instance_id, fzap_token_encrypted, fzap_base_url,
         fzap_webhook_id, webhook_secret_encrypted, webhook_path_token, phone_number, display_name)
      values ('${FZAP_B}', '${ORG_B}', 'fzap', 'inst-b', '\\x01'::bytea, 'https://fzap-b.example.com',
              'wh-b', '\\x00'::bytea, 'tok-fzap-9843-b', '+5511999990009', 'FZAP B teste');
    exception when unique_violation then null; end $b$;
  `);
});

describe("9843: credenciais FZAP são do servidor e o vínculo ativo é único", () => {
  it("⭐ o service role grava a sessão FZAP válida; o admin da organização não consegue ler o token cifrado nem gravar as colunas FZAP", () => {
    const erroInsert = erroDe(() =>
      sql(`
        begin;
        set local role authenticated;
        select set_config('request.jwt.claims', '{"sub":"${GOV_ADMIN}","role":"authenticated"}', true) is not null;
        insert into public.channel_sessions
          (organization_id, provider, fzap_token_encrypted, fzap_base_url)
        values ('${GOV_ORG}', 'fzap', '\\x01'::bytea, 'https://fzap.example.com');
        rollback;`),
    );
    expect(erroInsert).toContain(RECUSA);

    const erroUpdate = erroDe(() =>
      sql(`
        begin;
        ${linhaValida};
        set local role authenticated;
        select set_config('request.jwt.claims', '{"sub":"${GOV_ADMIN}","role":"authenticated"}', true) is not null;
        update public.channel_sessions set fzap_token_encrypted = '\\x02'::bytea where id = '${FZAP}';
        rollback;`),
    );
    expect(erroUpdate).toContain(RECUSA);

    const erroLeitura = erroDe(() =>
      sql(`
        begin;
        ${linhaValida};
        set local role authenticated;
        select set_config('request.jwt.claims', '{"sub":"${GOV_ADMIN}","role":"authenticated"}', true) is not null;
        select count(*) from public.channel_sessions where id = '${FZAP}' and fzap_token_encrypted is not null;
        rollback;`),
    );
    expect(erroLeitura).toMatch(/permission denied|42501/);
  });

  it("⭐ admin da organização A não enxerga nem altera a sessão FZAP da organização B (RLS cross-tenant)", () => {
    const leitura = sql(`
      begin;
      set local role authenticated;
      select set_config('request.jwt.claims', '{"sub":"${GOV_ADMIN}","role":"authenticated"}', true) is not null;
      select count(*) from public.channel_sessions where id = '${FZAP_B}';
      rollback;`);
    const linhas = leitura
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => /^\d+$/.test(l));
    expect(linhas.at(-1), "org A enxergou a sessão da org B").toBe("0");

    const alteradas = writeCountAs(
      GOV_ADMIN,
      `update public.channel_sessions set display_name = 'hackeado' where id = '${FZAP_B}'`,
    );
    expect(alteradas, "org A alterou a sessão da org B").toBe(0);
    expect(
      lastLine(sql(`select display_name from public.channel_sessions where id = '${FZAP_B}';`)),
    ).toBe("FZAP B teste");
  });

  it("⭐ authenticated lê as colunas não secretas da própria sessão FZAP (grant da 9843) sem ler o token", () => {
    const leitura = sql(`
      begin;
      ${linhaValida};
      set local role authenticated;
      select set_config('request.jwt.claims', '{"sub":"${GOV_ADMIN}","role":"authenticated"}', true) is not null;
      select fzap_instance_id || '|' || fzap_base_url || '|' || fzap_webhook_id
        from public.channel_sessions where id = '${FZAP}';
      rollback;`);
    const saida = leitura
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && l !== "ROLLBACK" && l !== "t");
    expect(saida.at(-1)).toBe("inst-1|https://fzap.example.com|wh-1");
  });

  it("⭐ sessão fzap sem token cifrado ou sem base URL é recusada pelo CHECK", () => {
    expect(tentarInsert("fzap", "fzap_base_url='https://fzap.example.com'")).toBe("check_violation");
    expect(tentarInsert("fzap", "fzap_token_encrypted='\\x01'::bytea")).toBe("check_violation");
  });

  it("⭐ índice único parcial: duplicata ativa levanta unique_violation com o nome do índice; arquivada não ocupa", () => {
    const duplicata = erroDe(() =>
      sql(`
        begin;
        ${linhaValida};
        insert into public.channel_sessions
          (organization_id, provider, fzap_instance_id, fzap_token_encrypted, fzap_base_url, webhook_secret_encrypted, webhook_path_token, phone_number)
        values ('${GOV_ORG}', 'fzap', 'inst-1', '\\x01'::bytea, 'https://fzap.example.com', '\\x00'::bytea, 'tok-2', '+5511999990002');
        rollback;`),
    );
    expect(duplicata).toContain("channel_sessions_fzap_instance_id_ativo_unique");

    expect(() =>
      sql(`
        begin;
        insert into public.channel_sessions
          (organization_id, provider, fzap_instance_id, fzap_token_encrypted, fzap_base_url, webhook_secret_encrypted, webhook_path_token, phone_number, archived_at)
        values ('${GOV_ORG}', 'fzap', 'inst-arq', '\\x01'::bytea, 'https://fzap.example.com', '\\x00'::bytea, 'tok-3', '+5511999990003', now());
        insert into public.channel_sessions
          (organization_id, provider, fzap_instance_id, fzap_token_encrypted, fzap_base_url, webhook_secret_encrypted, webhook_path_token, phone_number)
        values ('${GOV_ORG}', 'fzap', 'inst-arq', '\\x01'::bytea, 'https://fzap.example.com', '\\x00'::bytea, 'tok-4', '+5511999990004');
        rollback;`),
    ).not.toThrow();
  });

  it("webhook_events_log aceita provider fzap (a rota genérica arquiva com o provider da sessão)", () => {
    const saida = sql(`
      begin;
      ${linhaValida};
      insert into public.webhook_events_log (organization_id, channel_session_id, provider, http_method, raw_body, status)
      values ('${GOV_ORG}', '${FZAP}', 'fzap', 'POST', '{}', 'received') returning provider;
      rollback;`);
    const linhas = saida
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && l !== "ROLLBACK");
    expect(linhas).toContain("fzap");
  });
});
