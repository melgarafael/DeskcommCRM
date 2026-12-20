import { execFileSync } from "node:child_process";
import { beforeAll, describe, expect, it } from "vitest";

/**
 * #6239 — a medida do JWT no banco: a recusa de `requireRole` também vale para
 * a sessão que fala direto com o PostgREST. Com um administrador `alcance =
 * ['canais']` numa sessão `authenticated`:
 *
 *   · fora de canais ele é recusado nas conferências de administrador que
 *     ainda não declaram área (`fn_role_at_least(org, 'admin')` é falha
 *     fechada; a policy de `api_tokens` também), e não muda o alcance de
 *     ninguém ("ninguém dá mais do que tem");
 *   · em canais ele é aceito (`fn_alcanca_area(org, 'canais')` e a policy de
 *     escrita de `channel_sessions`);
 *   · o administrador sem `alcance` (completo) segue passando nos dois lados —
 *     controle positivo que impede o teste de passar simplesmente negando tudo.
 *
 * Mutação conferida: voltar `fn_role_at_least` à conferência só de papel (ou
 * `fn_alcanca_area` sempre verdadeira) derruba os testes de fora de canais.
 */

const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — run this suite via `pnpm test:db` (scripts/test-db.sh)");
}
const containerName: string = container;

function sql(script: string): string {
  return execFileSync(
    "docker",
    ["exec", "-i", containerName, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-tA", "-f", "-"],
    { input: script, encoding: "utf8" },
  ).trim();
}

/** Roda como `authenticated` com o JWT do usuário e devolve a ÚLTIMA linha da saída. */
function comoUsuario(userId: string, comando: string): string {
  const out = sql(`
    set role authenticated;
    select set_config('request.jwt.claims', '{"sub":"${userId}"}', false);
    ${comando}
  `);
  return out.split("\n").at(-1) ?? "";
}

const ORG = "eeeeeeee-0000-4000-8000-000000006239";
const LIM_CANAIS = "eeeeeeee-1111-4000-8000-000000006239";
const LIM_CRM = "eeeeeeee-2222-4000-8000-000000006239";
const FULL = "eeeeeeee-3333-4000-8000-000000006239";
const AGENTE = "eeeeeeee-4444-4000-8000-000000006239";
const ALVO = "eeeeeeee-5555-4000-8000-000000006239";
const SESSAO = "eeeeeeee-6666-4000-8000-000000006239";
const TOKEN = "eeeeeeee-7777-4000-8000-000000006239";

beforeAll(() => {
  // Sem PII real: e-mails e nomes sintéticos (LGPD).
  sql(`
    insert into auth.users (id, email) values
      ('${LIM_CANAIS}', 'alc6239-canais@invariant.test'),
      ('${LIM_CRM}', 'alc6239-crm@invariant.test'),
      ('${FULL}', 'alc6239-full@invariant.test'),
      ('${AGENTE}', 'alc6239-agente@invariant.test'),
      ('${ALVO}', 'alc6239-alvo@invariant.test')
      on conflict (id) do nothing;
    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG}', 'alc6239-org', 'Alc 6239 Org', 'Alc 6239')
      on conflict (id) do nothing;
    insert into public.user_organizations (user_id, organization_id, role, accepted_at, alcance) values
      ('${LIM_CANAIS}', '${ORG}', 'admin', now(), array['canais']::text[]),
      ('${LIM_CRM}', '${ORG}', 'admin', now(), array['crm']::text[]),
      ('${FULL}', '${ORG}', 'admin', now(), null),
      ('${AGENTE}', '${ORG}', 'agent', now(), null),
      ('${ALVO}', '${ORG}', 'admin', now(), array['crm']::text[])
      on conflict do nothing;
    insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
      values ('${SESSAO}', '${ORG}', 'alc6239-sessao', '\\x00'::bytea)
      on conflict (id) do nothing;
    insert into public.api_tokens (id, organization_id, created_by, name, prefix, token_hash)
      values ('${TOKEN}', '${ORG}', '${FULL}', 'alc6239-token', 'dsk_alc6239', '\\x00'::bytea)
      on conflict (id) do nothing;
  `);
});

describe("#6239 — alcance do administrador no banco (medida do JWT)", () => {
  it("admin com lista não passa em conferência de administrador sem área; o completo passa", () => {
    expect(comoUsuario(LIM_CANAIS, `select public.fn_role_at_least('${ORG}', 'admin');`)).toBe("f");
    expect(comoUsuario(LIM_CRM, `select public.fn_role_at_least('${ORG}', 'admin');`)).toBe("f");
    expect(comoUsuario(FULL, `select public.fn_role_at_least('${ORG}', 'admin');`)).toBe("t");
    expect(comoUsuario(AGENTE, `select public.fn_role_at_least('${ORG}', 'admin');`)).toBe("f");
  });

  it("fn_role_at_least de manager/agent não muda com o alcance", () => {
    expect(comoUsuario(LIM_CANAIS, `select public.fn_role_at_least('${ORG}', 'manager');`)).toBe("t");
    expect(comoUsuario(AGENTE, `select public.fn_role_at_least('${ORG}', 'agent');`)).toBe("t");
    expect(comoUsuario(AGENTE, `select public.fn_role_at_least('${ORG}', 'manager');`)).toBe("f");
  });

  it("fn_alcanca_area: 'canais' aceita quem tem a área; sem área é falha fechada", () => {
    expect(comoUsuario(LIM_CANAIS, `select public.fn_alcanca_area('${ORG}', 'canais');`)).toBe("t");
    expect(comoUsuario(LIM_CRM, `select public.fn_alcanca_area('${ORG}', 'canais');`)).toBe("f");
    expect(comoUsuario(FULL, `select public.fn_alcanca_area('${ORG}', 'canais');`)).toBe("t");
    expect(comoUsuario(AGENTE, `select public.fn_alcanca_area('${ORG}', 'canais');`)).toBe("f");
    expect(comoUsuario(LIM_CANAIS, `select public.fn_alcanca_area('${ORG}', null);`)).toBe("f");
    expect(comoUsuario(FULL, `select public.fn_alcanca_area('${ORG}', null);`)).toBe("t");
    expect(comoUsuario(AGENTE, `select public.fn_alcanca_area('${ORG}', null);`)).toBe("f");
  });

  it("fora de canais: policy de administrador sem área recusa o admin com lista (api_tokens)", () => {
    expect(comoUsuario(FULL, `select count(*) from public.api_tokens where id = '${TOKEN}';`)).toBe("1");
    expect(comoUsuario(LIM_CANAIS, `select count(*) from public.api_tokens where id = '${TOKEN}';`)).toBe("0");
    expect(comoUsuario(LIM_CRM, `select count(*) from public.api_tokens where id = '${TOKEN}';`)).toBe("0");
    expect(comoUsuario(AGENTE, `select count(*) from public.api_tokens where id = '${TOKEN}';`)).toBe("0");
  });

  it("em canais: policy de escrita de channel_sessions aceita o admin com 'canais' e recusa o resto", () => {
    const mexer = `with u as (
      update public.channel_sessions set display_name = display_name
       where id = '${SESSAO}' returning 1
    ) select count(*) from u;`;
    expect(comoUsuario(LIM_CANAIS, mexer)).toBe("1");
    expect(comoUsuario(FULL, mexer)).toBe("1");
    expect(comoUsuario(LIM_CRM, mexer)).toBe("0");
    expect(comoUsuario(AGENTE, mexer)).toBe("0");
  });

  it("catálogo: as policies de escrita de channel_sessions usam a área canais", () => {
    const n = sql(`
      select count(*) from pg_policy
       where polrelid = 'public.channel_sessions'::regclass
         and polname like 'channel_sessions_tenant_%'
         and polcmd in ('a', 'w', 'd')
         and coalesce(pg_get_expr(polqual, polrelid), pg_get_expr(polwithcheck, polrelid))
             ~ 'fn_alcanca_area\\(organization_id, ''canais''';
    `);
    expect(n).toBe("3");
  });

  it("ninguém dá mais do que tem: admin com lista não muda o alcance de ninguém; o completo muda (controle)", () => {
    const soltar = (user: string) => `with u as (
      update public.user_organizations set alcance = null
       where user_id = '${ALVO}' returning 1
    ) select count(*) from u;`;
    expect(comoUsuario(LIM_CANAIS, soltar(ALVO))).toBe("0");
    expect(comoUsuario(LIM_CRM, soltar(ALVO))).toBe("0");
    expect(comoUsuario(FULL, soltar(ALVO))).toBe("1");
  });
});
