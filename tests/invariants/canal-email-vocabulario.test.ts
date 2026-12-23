import { describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";
import { criarOrg, uuid } from "./cobranca-helpers";

/**
 * O banco aceita o canal de e-mail (`email`) — issue #1121, fatia T1.
 *
 * Roda no Postgres descartável que nasce do `supabase/baseline.sql`
 * (`TEST_DB_CONTAINER`, via `scripts/test-db.sh`). Cobra COMPORTAMENTO: a linha
 * certa entra, a errada é RECUSADA pelo nome da trava que a recusou. Sem o nome
 * no erro, "rejeitou" não distingue o CHECK certo de um NOT NULL ou de um
 * índice, e o caso passaria verde pelo motivo errado.
 */

const P = "e4a10001-0000-4000-8000";

let sequencia = 0;

/** Org descartável por caso: as travas são por organização. */
function novaOrg(): string {
  sequencia += 1;
  const id = uuid(P, sequencia);
  criarOrg(id, `email-banco-${sequencia}`);
  return id;
}

/** INSERT de sessão, SEM `;`. Quem chama decide as colunas do canal. */
function insercao(org: string, cols: Record<string, string>): string {
  const nomes = ["organization_id", "webhook_secret_encrypted", ...Object.keys(cols)];
  const vals = [`'${org}'`, `'\\x00'::bytea`, ...Object.values(cols)];
  return `insert into public.channel_sessions (${nomes.join(", ")}) values (${vals.join(", ")})`;
}

/** Stderr do psql quando o script falha, ou "" quando passa. */
function erroDe(script: string): string {
  try {
    sql(`${script};`);
    return "";
  } catch (e) {
    // execFileSync joga o stderr do psql em `stderr`; a mensagem do Error só traz o exit.
    const err = e as { stderr?: Buffer | string; message?: string };
    return String(err.stderr ?? "") + String(err.message ?? "");
  }
}

describe("e-mail · o banco aceita provider email", () => {
  it("aceita provider 'email' com o endereço da caixa", () => {
    const org = novaOrg();
    expect(
      erroDe(insercao(org, { provider: "'email'", email_address: "'atendimento@empresa-teste.com'" })),
    ).toBe("");
  });

  it("recusa provider 'email' sem endereço (provider_ref_check)", () => {
    const org = novaOrg();
    const msg = erroDe(insercao(org, { provider: "'email'" }));
    expect(msg).toMatch(/channel_sessions_provider_ref_check/);
  });

  it("aceita conversations.channel = 'email'", () => {
    const org = novaOrg();
    const sessao = uuid(P, 10_000 + sequencia);
    const contato = uuid(P, 20_000 + sequencia);
    const conversa = uuid(P, 30_000 + sequencia);
    const script = `
      ${insercao(org, { id: `'${sessao}'`, provider: "'email'", email_address: `'caixa_${sequencia}@empresa-teste.com'` })};
      insert into public.contacts (id, organization_id, display_name, email) values ('${contato}', '${org}', 'Contato fictício', 'contato@empresa-teste.com');
      insert into public.conversations (id, organization_id, contact_id, channel_session_id, status, channel)
        values ('${conversa}', '${org}', '${contato}', '${sessao}', 'open', 'email');
    `;
    expect(erroDe(script)).toBe("");
  });

  it("recusa conversations.channel fora do vocabulário (conversations_channel_check)", () => {
    const org = novaOrg();
    const sessao = uuid(P, 40_000 + sequencia);
    const contato = uuid(P, 50_000 + sequencia);
    const script = `
      ${insercao(org, { id: `'${sessao}'`, provider: "'email'", email_address: `'caixa_invalida_${sequencia}@empresa-teste.com'` })};
      insert into public.contacts (id, organization_id, display_name) values ('${contato}', '${org}', 'Contato fictício');
      insert into public.conversations (id, organization_id, contact_id, channel_session_id, status, channel)
        values ('${uuid(P, 60_000 + sequencia)}', '${org}', '${contato}', '${sessao}', 'open', 'canal_inexistente');
    `;
    expect(erroDe(script)).toMatch(/conversations_channel_check/);
  });

  it("recusa provider fora do vocabulário (channel_sessions_provider_check)", () => {
    const org = novaOrg();
    const msg = erroDe(insercao(org, { provider: "'canal_inexistente'", email_address: "'x@empresa-teste.com'" }));
    expect(msg).toMatch(/channel_sessions_provider_check/);
  });
});

describe("e-mail · um endereço ativo por organização", () => {
  it("duas sessões ATIVAS da mesma org com o mesmo endereço são recusadas", () => {
    const endereco = "'caixa_repetida@empresa-teste.com'";
    const org = novaOrg();
    expect(erroDe(insercao(org, { provider: "'email'", email_address: endereco }))).toBe("");
    const msg = erroDe(insercao(org, { provider: "'email'", email_address: endereco }));
    expect(msg).toMatch(/23505|channel_sessions_email_address_org_ativo_unique/);
  });

  it("uma sessão ARQUIVADA mais uma ATIVA com o mesmo endereço passa", () => {
    const org = novaOrg();
    expect(
      erroDe(
        insercao(org, {
          provider: "'email'",
          email_address: "'caixa_arquivada@empresa-teste.com'",
          archived_at: "now()",
        }),
      ),
    ).toBe("");
    expect(
      erroDe(
        insercao(org, {
          provider: "'email'",
          email_address: "'caixa_arquivada@empresa-teste.com'",
        }),
      ),
    ).toBe("");
  });

  it("dois endereços ativos DIFERENTES na mesma org passam", () => {
    const org = novaOrg();
    expect(
      erroDe(insercao(org, { provider: "'email'", email_address: "'vendas@empresa-teste.com'" })),
    ).toBe("");
    expect(
      erroDe(insercao(org, { provider: "'email'", email_address: "'suporte@empresa-teste.com'" })),
    ).toBe("");
  });
});
