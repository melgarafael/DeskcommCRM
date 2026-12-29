/**
 * 9796 — OS VÍNCULOS DA LINHA SÃO DA ORGANIZAÇÃO DELA.
 *
 *   1. tarefa: negócio, contato, demanda e série são da organização da tarefa, para todo
 *      escritor, com a mesma recusa (23503) de um id que não existe;
 *   2. as outras tabelas que a sessão grava seguem a mesma regra;
 *   3. a organização da ficha, da conversa, do negócio e da demanda não muda pela sessão;
 *   4. a atualização desfaz o vínculo de fora numa tarefa, sem apagar a tarefa.
 *
 * Cada recusa tem o par que passa, e cada caso roda numa transação desfeita. ANA é
 * `manager` nas DUAS organizações: a recusa não se confunde com a falta de vínculo dela.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";

const N = "97960000";
const ANA = `${N}-1111-4000-8000-000000000001`;
const NAO_EXISTE = `${N}-ffff-4000-8000-000000000001`;
const daOrg = (letra: "a" | "b") => {
  const id = (grupo: string) => `${N}-${grupo}-4000-8000-00000000000${letra}`;
  return {
    org: id("0000"), canal: id("2222"), contato: id("3333"), conversa: id("4444"), funil: id("5555"),
    etapa: id("6666"), negocio: id("7777"), demanda: id("8888"), tarefa: id("9999"), mensagem: id("aaaa"),
  };
};
const A = daOrg("a");
const B = daOrg("b");
const RECUSA = "vinculos_da_organizacao_da_linha";
const RECUSA_DA_ORGANIZACAO = "organizacao_da_linha_so_pelo_servidor";
type Papel = "authenticated" | "service_role";

/** Roda numa transação desfeita. Devolve o que vier depois de `R:`, ou o erro com o SQLSTATE. */
function rodar(papel: Papel, comando: string, preparar = "", depois = ""): string {
  const claims = papel === "authenticated" ? { role: papel, sub: ANA } : { role: papel };
  try {
    const saida = execFileSync(
      "docker",
      ["exec", "-i", process.env.TEST_DB_CONTAINER!, "psql", "-U", "postgres", "-d", "postgres",
        "-v", "ON_ERROR_STOP=1", "-v", "VERBOSITY=verbose", "-tA", "-f", "-"],
      {
        input: `begin;
          ${preparar}
          set local role ${papel};
          select set_config('request.jwt.claims', '${JSON.stringify(claims)}', true);
          ${comando}
          reset role;
          ${depois}
          rollback;`,
        encoding: "utf8",
        stdio: "pipe",
      },
    );
    return /^R:(.*)$/m.exec(saida)?.[1] ?? saida;
  } catch (erro) {
    return (erro as { stderr?: string }).stderr ?? String(erro);
  }
}
const linhas = (dml: string) => `with w as (${dml} returning 1) select 'R:' || count(*) from w;`;

const criarTarefa = (coluna: string, id: string) => linhas(
  `insert into public.crm_tasks (organization_id, title, assigned_to, created_by, ${coluna})
   values ('${A.org}', 'nova', '${ANA}', '${ANA}', '${id}')`,
);
const mudarTarefa = (set: string) => linhas(`update public.crm_tasks set ${set} where id = '${A.tarefa}'`);

beforeAll(() => {
  sql(`insert into auth.users (id, email) values ('${ANA}', 'ana-9796@invariant.test');`);
  for (const [o, nome] of [[A, "a"], [B, "b"]] as const) {
    sql(`
      insert into public.organizations (id, slug, legal_name, display_name) values ('${o.org}', 'vinculos-${nome}', '${nome}', '${nome}');
      insert into public.user_organizations (user_id, organization_id, role, accepted_at) values ('${ANA}', '${o.org}', 'manager', now());
      insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
        values ('${o.canal}', '${o.org}', 'vinculos-${nome}', '\\x00');
      insert into public.contacts (id, organization_id, display_name) values ('${o.contato}', '${o.org}', 'Contato ${nome}');
      insert into public.conversations (id, organization_id, contact_id, channel_session_id, status)
        values ('${o.conversa}', '${o.org}', '${o.contato}', '${o.canal}', 'open');
      insert into public.crm_pipelines (id, organization_id, name, slug) values ('${o.funil}', '${o.org}', 'Funil', 'vinculos-${nome}');
      insert into public.crm_stages (id, organization_id, pipeline_id, name, slug, position) values ('${o.etapa}', '${o.org}', '${o.funil}', 'Etapa', 'etapa', 1);
      insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, contact_id, title, position_in_stage)
        values ('${o.negocio}', '${o.org}', '${o.funil}', '${o.etapa}', '${o.contato}', 'Negócio ${nome}', 1);
      insert into public.demandas (id, organization_id, contact_id) values ('${o.demanda}', '${o.org}', '${o.contato}');
      insert into public.crm_tasks (id, organization_id, title, assigned_to, created_by) values ('${o.tarefa}', '${o.org}', 'Tarefa ${nome}', '${ANA}', '${ANA}');
      insert into public.messages (id, organization_id, conversation_id, channel_session_id, contact_id, type, direction, sent_via, body)
        values ('${o.mensagem}', '${o.org}', '${o.conversa}', '${o.canal}', '${o.contato}', 'text', 'inbound', 'external_device', 'oi');
    `);
  }
});

const VINCULOS = [
  ["lead_id", A.negocio, B.negocio],
  ["contact_id", A.contato, B.contato],
  ["demanda_id", A.demanda, B.demanda],
  ["recurrence_source_id", A.tarefa, B.tarefa],
] as const;

describe.each(["authenticated", "service_role"] as const)("tarefa gravada por %s", (papel) => {
  it.each(VINCULOS)("criar: %s é da organização da tarefa", (coluna, daMesma, deFora) => {
    expect(rodar(papel, criarTarefa(coluna, daMesma))).toBe("1");
    const recusa = rodar(papel, criarTarefa(coluna, deFora));
    expect(recusa).toContain(`23503: ${RECUSA}`);
    // A recusa é a mesma para um id que não existe.
    expect(rodar(papel, criarTarefa(coluna, NAO_EXISTE))).toBe(recusa);
  });

  it.each(VINCULOS.filter(([c]) => c !== "recurrence_source_id"))("editar: %s é da organização da tarefa", (coluna, daMesma, deFora) => {
    expect(rodar(papel, mudarTarefa(`${coluna} = '${daMesma}'`))).toBe("1");
    expect(rodar(papel, mudarTarefa(`${coluna} = '${deFora}'`))).toContain(`23503: ${RECUSA}`);
  });

  it("mudar a organização da tarefa confere os vínculos que ficam", () => {
    const comNegocio = `update public.crm_tasks set lead_id = '${A.negocio}' where id = '${A.tarefa}';`;
    expect(rodar(papel, mudarTarefa(`organization_id = '${B.org}'`), comNegocio)).toContain(RECUSA);
  });

  it("CONTROLE: sem vínculo, a tarefa nasce, muda e desfaz vínculo", () => {
    expect(rodar(papel, linhas(`insert into public.crm_tasks (organization_id, title, created_by) values ('${A.org}', 'solta', '${ANA}')`))).toBe("1");
    expect(rodar(papel, mudarTarefa("status = 'done', lead_id = null"),
      `update public.crm_tasks set lead_id = '${A.negocio}' where id = '${A.tarefa}';`)).toBe("1");
  });
});

it("quem não é da organização da linha para na RLS, com ou sem vínculo dela", () => {
  const naB = (negocio: string) => linhas(
    `insert into public.crm_tasks (organization_id, title, lead_id) values ('${B.org}', 'x', '${negocio}')`);
  const soDaA = `delete from public.user_organizations where user_id = '${ANA}' and organization_id = '${B.org}';`;
  const comODela = rodar("authenticated", naB(B.negocio), soDaA);
  expect(comODela).toContain("row-level security");
  expect(rodar("authenticated", naB(A.negocio), soDaA)).toBe(comODela);
});

it("apagar o negócio e o contato solta o vínculo e mantém a tarefa", () => {
  const comTudo = `update public.crm_tasks set lead_id = '${A.negocio}', contact_id = '${A.contato}', demanda_id = '${A.demanda}' where id = '${A.tarefa}';`;
  expect(rodar("service_role", `delete from public.crm_leads where id = '${A.negocio}';`, comTudo,
    `select 'R:' || (lead_id is null) || '|' || (contact_id is not null) from public.crm_tasks where id = '${A.tarefa}';`)).toBe("true|true");
});

describe("as outras tabelas que a sessão grava", () => {
  const TABELAS = [
    ["demandas", `insert into public.demandas (organization_id, contact_id) values ('${A.org}', '$')`, A.contato, B.contato],
    ["demanda_conversas", `insert into public.demanda_conversas (organization_id, demanda_id, conversation_id) values ('${A.org}', '${A.demanda}', '$')`, A.conversa, B.conversa],
    ["crm_lead_links", `insert into public.crm_lead_links (organization_id, lead_id, target_kind, target_id, link_kind) values ('${A.org}', '$', 'contact', '${A.contato}', 'related')`, A.negocio, B.negocio],
    ["contact_field_proposals", `update public.contact_field_proposals set message_id = '$' where organization_id = '${A.org}'`, A.mensagem, B.mensagem],
  ] as const;
  const PROPOSTA = `insert into public.contact_field_proposals (organization_id, contact_id, campo, valor_proposto, expires_at) values ('${A.org}', '${A.contato}', 'name', 'Ana', now() + interval '1 day');`;

  it.each(TABELAS)("%s: o vínculo é da organização da linha", (tabela, dml, daMesma, deFora) => {
    const preparar = tabela === "contact_field_proposals" ? PROPOSTA : "";
    expect(rodar("authenticated", linhas(dml.replaceAll("$", daMesma)), preparar)).toBe("1");
    expect(rodar("authenticated", linhas(dml.replaceAll("$", deFora)), preparar)).toContain(`23503: ${RECUSA}`);
  });

  // Censo pelo catálogo: tabela que a sessão grava, com vínculo de uma destas colunas, tem
  // o gatilho ou uma policy de escrita que confere a organização do vínculo.
  it("toda tabela que a sessão grava com um destes vínculos tem a conferência", () => {
    const semConferencia = sql(`
      select c.relname from pg_class c
       where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
         and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'organization_id' and not a.attisdropped)
         and exists (select 1 from pg_attribute a where a.attrelid = c.oid and not a.attisdropped
              and a.attname in ('lead_id', 'crm_lead_id', 'contact_id', 'conversation_id', 'demanda_id'))
         and (has_table_privilege('authenticated', c.oid, 'INSERT') or has_any_column_privilege('authenticated', c.oid, 'UPDATE'))
         and exists (select 1 from pg_policy p where p.polrelid = c.oid and p.polpermissive and p.polcmd in ('*', 'a', 'w'))
         and not exists (select 1 from pg_trigger t where t.tgrelid = c.oid and t.tgname = '0_vinculos_da_organizacao_da_linha')
       order by 1;`).split("\n");
    expect(semConferencia).toEqual([
      "conversation_drafts", // policy: a conversa é da organização da linha
      "conversation_notes", // policy: a conversa é da organização da linha
      "conversations", // fn_contato_e_canal_da_organizacao_da_linha (9792)
      "crm_lead_attachments", // policy: o negócio é da organização da linha
      "crm_leads", // fn_lead_so_liga_a_propria_empresa (0403)
      "crm_proposals", // fn_verificar_org_da_proposta (0465)
      "messages", // policy: contato e canal da própria conversa
    ]);
  });
});

describe("a organização da linha não muda pela sessão", () => {
  it.each([["contacts", A.contato], ["conversations", A.conversa], ["crm_leads", A.negocio], ["demandas", A.demanda]])(
    "%s",
    (tabela, id) => {
      const mudar = (set: string) => linhas(`update public.${tabela} set ${set} where id = '${id}'`);
      // O negócio com contato para antes, em `fn_lead_so_liga_a_propria_empresa`.
      const preparar = `update public.crm_leads set contact_id = null, owner_user_id = null where id = '${A.negocio}';`;
      expect(rodar("authenticated", mudar(`organization_id = '${B.org}'`), preparar)).toContain(`42501: ${RECUSA_DA_ORGANIZACAO}`);
      expect(rodar("authenticated", mudar(`organization_id = '${A.org}', updated_at = now()`))).toBe("1");
    },
  );
});

it("a atualização desfaz o vínculo de fora, mantém o certo e não apaga a tarefa", () => {
  const migration = readFileSync(
    join(process.cwd(), "supabase/migrations/20261223140000_9796_vinculos_da_organizacao_da_linha.sql"), "utf8");
  const deFora = `
    alter table public.crm_tasks disable trigger "0_vinculos_da_organizacao_da_linha";
    update public.crm_tasks set lead_id = '${B.negocio}', contact_id = '${B.contato}', demanda_id = '${A.demanda}', recurrence_source_id = '${B.tarefa}'
     where id = '${A.tarefa}';
    update public.crm_tasks set lead_id = '${B.negocio}' where id = '${B.tarefa}';`;
  expect(sql(`begin; ${deFora} ${migration}
    select 'R:' || coalesce(lead_id::text, '-') || '|' || coalesce(contact_id::text, '-') || '|' || coalesce(demanda_id::text, '-') || '|' || coalesce(recurrence_source_id::text, '-')
      from public.crm_tasks where id in ('${A.tarefa}', '${B.tarefa}') order by id;
    rollback;`).match(/^R:.*$/gm)).toEqual([`R:-|-|${A.demanda}|-`, `R:${B.negocio}|-|-|-`]);
});
