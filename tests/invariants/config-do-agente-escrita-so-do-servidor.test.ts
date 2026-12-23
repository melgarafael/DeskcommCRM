/**
 * 9790 — A CONFIGURAÇÃO DO AGENTE É ESCRITA PELO SERVIDOR, E O ENDEREÇO DE RECEBIMENTO
 * DOS CANAIS NÃO SAI PARA A SESSÃO.
 *
 * Mede o banco instalado do zero (baseline aplicado uma vez) e o atualizado (duas), pelo
 * catálogo, e o comportamento com o JWT de cada papel. Cada recusa tem o par que passa.
 */
import { execFileSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { GOV_ADMIN, GOV_AGENT_A, GOV_MANAGER, GOV_ORG, GOV_PIPELINE, GOV_SESSION, GOV_STAGE, GOV_VIEWER, countAs, seedGov, sql } from "./gov-helpers";

const container = process.env.TEST_DB_CONTAINER;
const molde = process.env.TEST_DB_TEMPLATE_UMA_APLICACAO;
if (!container || !molde) {
  throw new Error("TEST_DB_CONTAINER/TEST_DB_TEMPLATE_UMA_APLICACAO ausentes — rode via `pnpm test:db` (scripts/test-db.sh).");
}
const INSTALADO = "inv_9790_uma_aplicacao";
const FONTE = "97900000-2222-4000-8000-000000000001";
const TELEFONE = "97900000-3333-4000-8000-000000000001";

const DO_SERVIDOR = [
  "agent_inbox_items", "ai_agent_runs", "before_send_traces", "channel_knobs", "channel_session_health",
  "cron_jobs", "disclosure_template_pointers", "disclosure_template_versions", "flywheel_distiller_proposals",
  "flywheel_judge_verdicts", "job_queue", "judge_alignment_pool", "knowledge_searches", "lead_checkpoints",
  "lead_notes", "lead_state", "lead_state_transitions", "llm_calls", "metrics", "org_memory_entries",
  "org_memory_pointers", "org_memory_versions", "outbound_copies", "pacing_ledger", "playbook_pointers",
  "playbook_versions", "promise_table_pointers", "promise_table_versions", "reentry_knob_pointers",
  "reentry_knob_versions", "reentry_template_pointers", "reentry_template_versions", "send_ledger",
  "skill_activations", "skill_pointers", "skill_versions",
];

function psql(db: string, script: string): string {
  return execFileSync(
    "docker",
    ["exec", "-i", container as string, "psql", "-U", "postgres", "-d", db, "-v", "ON_ERROR_STOP=1", "-qtA", "-f", "-"],
    { input: script, encoding: "utf8", stdio: "pipe" },
  ).trim();
}
const linhas = (saida: string) => (saida === "" ? [] : saida.split("\n"));

/** Roda o DML e desfaz. Devolve as linhas afetadas, ou o texto do erro. */
function tentar(papel: "authenticated" | "service_role", usuario: string | null, dml: string): string {
  try {
    const saida = psql(
      "postgres",
      `begin;
       set local role ${papel};
       select set_config('request.jwt.claims', '${usuario ? JSON.stringify({ sub: usuario, role: papel }) : "{}"}', true);
       with w as (${dml} returning 1) select 'L:' || count(*) from w;
       rollback;`,
    );
    return /L:(\d+)/.exec(saida)?.[1] ?? saida;
  } catch (erro) {
    return (erro as { stderr?: string }).stderr ?? String(erro);
  }
}

beforeAll(() => {
  psql("template1", `drop database if exists ${INSTALADO} with (force);\ncreate database ${INSTALADO} template ${molde};`);
  seedGov();
  sql(`
    insert into public.lead_notes (organization_id, contact_id, headline, body)
      select '${GOV_ORG}', id, 'nota 9790', 'corpo' from public.contacts where organization_id = '${GOV_ORG}' limit 1;
    insert into public.meta_templates (organization_id, waba_id, name, language, status, components, contract_hash)
      values ('${GOV_ORG}', 'waba-9790', 'aviso', 'pt_BR', 'APPROVED', '[]'::jsonb, 'h');
    insert into public.phone_numbers (id, organization_id, number, trunk_endpoint)
      values ('${TELEFONE}', '${GOV_ORG}', '+5511979000000', 'tronco-9790');
    insert into public.webhook_sources (id, organization_id, name, path_token, default_pipeline_id, default_stage_id)
      values ('${FONTE}', '${GOV_ORG}', 'Fonte 9790', 'endereco-9790', '${GOV_PIPELINE}', '${GOV_STAGE}');
  `);
});

afterAll(() => {
  psql("template1", `drop database if exists ${INSTALADO} with (force);`);
  sql(`
    delete from public.webhook_sources where id = '${FONTE}';
    delete from public.phone_numbers where id = '${TELEFONE}';
    delete from public.meta_templates where waba_id = 'waba-9790';
    delete from public.lead_notes where headline = 'nota 9790';
  `);
});

describe.each([["instalação", INSTALADO], ["atualização", "postgres"]])("catálogo — %s", (_modo, db) => {
  it("tabela com a policy `_all` só dá escrita à sessão com papel mínimo ao lado", () => {
    const abertas = linhas(
      psql(
        db,
        `with p as materialized (select * from pg_policies where schemaname = 'public')
         select p.tablename from p
          where p.permissive = 'PERMISSIVE' and p.cmd = 'ALL'
            and p.policyname = 'tenant_isolation_' || p.tablename || '_all'
            and p.qual !~ 'role_at_least'
            and has_table_privilege('authenticated', format('public.%I', p.tablename), 'insert, update, delete')
            and not exists (select 1 from p r where r.tablename = p.tablename
                              and r.permissive = 'RESTRICTIVE' and r.cmd = 'INSERT' and r.with_check ~ 'role_at_least')
          order by 1;`,
      ),
    );
    expect(abertas).toEqual([]);
  });

  it("as tabelas do servidor: a sessão lê e não escreve; anon não alcança; o servidor escreve", () => {
    const fora = linhas(
      psql(
        db,
        `select t || ':' || has_table_privilege('authenticated', 'public.' || t, 'select')
                  || ':' || has_table_privilege('authenticated', 'public.' || t, 'insert, update, delete, truncate')
                  || ':' || has_table_privilege('anon', 'public.' || t, 'select, insert, update, delete')
                  || ':' || (has_table_privilege('service_role', 'public.' || t, 'insert')
                             and has_table_privilege('service_role', 'public.' || t, 'delete'))
           from unnest(array[${DO_SERVIDOR.map((t) => `'${t}'`).join(",")}]) t;`,
      ),
    ).filter((l) => !l.endsWith(":true:false:false:true"));
    expect(fora).toEqual([]);
  });

  it.each(["channel_sessions", "tenant_integrations"])(
    "%s: a sessão lê toda coluna menos o endereço de recebimento e os segredos",
    (tabela) => {
      const colunas = linhas(
        psql(
          db,
          `select a.attname || '=' || has_column_privilege('authenticated', a.attrelid, a.attname, 'select')
             from pg_attribute a
            where a.attrelid = 'public.${tabela}'::regclass and a.attnum > 0 and not a.attisdropped;`,
        ),
      );
      const fechada = (c: string) => /_encrypted$/.test(c) || ["webhook_path_token", "meta_webhook_override_uri"].includes(c);
      expect(colunas.map((l) => l.split("=")[0]!)).toEqual(expect.arrayContaining(["webhook_path_token", "status"]));
      // Coluna nova: `grant select (<coluna>)` na migration dela, ou o nome terminado em `_encrypted`.
      expect(colunas.filter((l) => l !== `${l.split("=")[0]}=${!fechada(l.split("=")[0]!)}`)).toEqual([]);
      expect(psql(db, `select has_any_column_privilege('anon', 'public.${tabela}', 'select');`)).toBe("f");
    },
  );

  it("webhook_events_log é só do servidor", () => {
    expect(
      psql(
        db,
        `select has_any_column_privilege('authenticated', 'public.webhook_events_log', 'select, insert, update')
             || '|' || has_any_column_privilege('anon', 'public.webhook_events_log', 'select')
             || '|' || has_table_privilege('service_role', 'public.webhook_events_log', 'select');`,
      ),
    ).toBe("false|false|true");
  });
});

describe("comportamento por papel", () => {
  it.each([["viewer", GOV_VIEWER], ["agent", GOV_AGENT_A], ["admin", GOV_ADMIN]])(
    "%s lê as notas do negócio e não as escreve; o servidor escreve",
    (_papel, usuario) => {
      const mudar = `update public.lead_notes set headline = headline where organization_id = '${GOV_ORG}'`;
      expect(countAs(usuario, `select count(*) from public.lead_notes where organization_id = '${GOV_ORG}';`)).toBeGreaterThan(0);
      expect(tentar("authenticated", usuario, mudar)).toContain("permission denied");
      expect(Number(tentar("service_role", null, mudar))).toBeGreaterThan(0);
    },
  );

  it.each([
    ["meta_templates", `waba_id = 'waba-9790'`, [GOV_VIEWER, GOV_AGENT_A, GOV_MANAGER], [GOV_ADMIN]],
    ["phone_numbers", `id = '${TELEFONE}'`, [GOV_VIEWER, GOV_AGENT_A], [GOV_MANAGER, GOV_ADMIN]],
  ])("%s é escrita com o papel da rota, e lida por todos", (tabela, alvo, recusados, aceitos) => {
    const comandos = [
      `update public.${tabela} set organization_id = organization_id where ${alvo}`,
      `delete from public.${tabela} where ${alvo}`,
    ];
    const criar = `insert into public.${tabela} (organization_id) values ('${GOV_ORG}')`;
    for (const usuario of recusados) {
      expect(countAs(usuario, `select count(*) from public.${tabela} where ${alvo};`)).toBe(1);
      for (const c of comandos) expect(tentar("authenticated", usuario, c)).toBe("0");
      expect(tentar("authenticated", usuario, criar)).toContain("row-level security");
    }
    for (const usuario of aceitos) {
      for (const c of comandos) expect(tentar("authenticated", usuario, c)).toBe("1");
      // O WITH CHECK vem antes do NOT NULL: quem tem o papel esbarra na coluna que falta.
      expect(tentar("authenticated", usuario, criar)).toContain("not-null");
    }
  });

  it("webhook_sources é lida de manager para cima", () => {
    const contar = `select count(*) from public.webhook_sources where id = '${FONTE}';`;
    expect([GOV_VIEWER, GOV_AGENT_A, GOV_MANAGER, GOV_ADMIN].map((u) => countAs(u, contar))).toEqual([0, 0, 1, 1]);
  });

  it("channel_sessions: a tela lê a conexão; endereço e segredos, nem o admin pela sessão", () => {
    expect(countAs(GOV_VIEWER, `select count(id) from public.channel_sessions where id = '${GOV_SESSION}' and status is not null;`)).toBe(1);
    for (const coluna of ["webhook_path_token", "webhook_secret_encrypted", "meta_token_encrypted", "meta_webhook_override_uri", "*"]) {
      expect(() => countAs(GOV_ADMIN, `select ${coluna} from public.channel_sessions where id = '${GOV_SESSION}';`)).toThrow(/permission denied/);
    }
    // Gravar pela sessão segue valendo para o admin.
    expect(tentar("authenticated", GOV_ADMIN, `update public.channel_sessions set display_name = 'x' where id = '${GOV_SESSION}'`)).toBe("1");
  });
});
