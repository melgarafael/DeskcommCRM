/**
 * O MODELO DO AVISO DE AGENDAMENTO NO BANCO — migration 9812.
 *
 * `fn_definir_modelo_do_aviso_de_agendamento` é a porta de escrita de
 * `config_aviso_de_agendamento.modelo_id`. Perguntas que só um Postgres de
 * verdade responde:
 *
 *   · PORTA — só o admin da organização grava, só a linha dela muda, e a anon
 *     key não alcança a função;
 *   · CONEXÃO — o modelo tem de ser da conexão que leva o aviso (a do aviso de
 *     caso, com `usa_numero_do_aviso_de_caso`), ou da conta Meta dela quando o
 *     modelo não tem conexão gravada; modelo de outra conexão ou de outra
 *     organização é recusado;
 *   · SEM CONFIGURAÇÃO — a organização que ainda não salvou o aviso é recusada,
 *     em vez de criar uma linha pela metade.
 *
 * Sabotagens previstas: trocar `'admin'` por `'agent'` deixa vermelho só o caso
 * do `agent`; tirar o filtro `t.organization_id = p_org` deixa vermelho só o
 * caso do modelo do vizinho; tirar o `revoke ... from public, anon` deixa
 * vermelho só o caso da anon.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { motivoDoErro, sql } from "./psql-transporte";

// Namespace próprio (98120000-).
const ORG_A = "98120000-0000-4000-8000-000000000001";
const ORG_B = "98120000-0000-4000-8000-000000000002";
const ADMIN_A = "98120000-1111-4000-8000-000000000001";
const ATENDENTE_A = "98120000-1111-4000-8000-000000000002";
const ADMIN_B = "98120000-1111-4000-8000-000000000003";
const SESSAO_OFICIAL_A = "98120000-2222-4000-8000-000000000001";
const SESSAO_OUTRA_A = "98120000-2222-4000-8000-000000000002";
const SESSAO_B = "98120000-2222-4000-8000-000000000003";
const MODELO_A = "98120000-3333-4000-8000-000000000001";
const MODELO_DA_CONTA = "98120000-3333-4000-8000-000000000002";
const MODELO_DE_OUTRA_CONEXAO = "98120000-3333-4000-8000-000000000003";
const MODELO_B = "98120000-3333-4000-8000-000000000004";

const CORPO = `'[{"type":"BODY","text":"📅 Agenda\\n\\n{{1}}"}]'::jsonb`;

function comoMembro(userId: string): string {
  return `set role authenticated;
    select set_config('request.jwt.claims', '{"sub":"${userId}"}', false);`;
}

function erroDe(comando: string): string {
  try {
    sql(comando);
    return "";
  } catch (e) {
    return motivoDoErro(e);
  }
}

function valor(consulta: string): string {
  return (sql(consulta).trim().split("\n").at(-1) ?? "").trim();
}

const definir = (org: string, modelo: string | null) =>
  `select coalesce(public.fn_definir_modelo_do_aviso_de_agendamento('${org}', ${modelo === null ? "null" : `'${modelo}'`})::text, '<nulo>');`;
const modeloGravado = (org: string) =>
  valor(`select coalesce(modelo_id::text, '<nulo>') from public.config_aviso_de_agendamento where organization_id = '${org}'`);

beforeAll(() => {
  sql(`
    insert into auth.users (id, email) values
      ('${ADMIN_A}',     'modelo-9994-admin-a@invariant.test'),
      ('${ATENDENTE_A}', 'modelo-9994-agent-a@invariant.test'),
      ('${ADMIN_B}',     'modelo-9994-admin-b@invariant.test')
      on conflict do nothing;

    insert into public.organizations (id, slug, legal_name, display_name) values
      ('${ORG_A}', 'modelo-9994-a', 'Modelo 9994 A', 'Modelo 9994 A'),
      ('${ORG_B}', 'modelo-9994-b', 'Modelo 9994 B', 'Modelo 9994 B')
      on conflict do nothing;

    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ('${ADMIN_A}',     '${ORG_A}', 'admin', now()),
      ('${ATENDENTE_A}', '${ORG_A}', 'agent', now()),
      ('${ADMIN_B}',     '${ORG_B}', 'admin', now())
      on conflict do nothing;

    do $seed$ begin
      insert into public.channel_sessions (id, organization_id, provider, meta_phone_number_id, meta_waba_id, status, webhook_secret_encrypted)
        values ('${SESSAO_OFICIAL_A}', '${ORG_A}', 'meta_cloud', '9994-pn', '9994-conta', 'WORKING', '\\x00'::bytea);
    exception when unique_violation then null; end $seed$;
    do $seed$ begin
      insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
        values ('${SESSAO_OUTRA_A}', '${ORG_A}', 'modelo-9994-outra', '\\x00'::bytea);
    exception when unique_violation then null; end $seed$;
    do $seed$ begin
      insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
        values ('${SESSAO_B}', '${ORG_B}', 'modelo-9994-b', '\\x00'::bytea);
    exception when unique_violation then null; end $seed$;

    insert into public.meta_templates (id, organization_id, waba_id, name, language, status, components, contract_hash, channel_session_id) values
      ('${MODELO_A}',                '${ORG_A}', '9994-conta', 'aviso_agenda_a',     'es', 'APPROVED', ${CORPO}, '', '${SESSAO_OFICIAL_A}'),
      ('${MODELO_DA_CONTA}',         '${ORG_A}', '9994-conta', 'aviso_agenda_conta', 'es', 'APPROVED', ${CORPO}, '', null),
      ('${MODELO_DE_OUTRA_CONEXAO}', '${ORG_A}', 'outra-conta', 'aviso_agenda_outra', 'es', 'APPROVED', ${CORPO}, '', '${SESSAO_OUTRA_A}'),
      ('${MODELO_B}',                '${ORG_B}', 'conta-b',    'aviso_agenda_b',     'es', 'APPROVED', ${CORPO}, '', '${SESSAO_B}')
      on conflict do nothing;

    insert into public.config_aviso_de_caso (organization_id, channel_session_id, telefone_destino, ligado)
      values ('${ORG_A}', '${SESSAO_OFICIAL_A}', '+595991000001', true)
      on conflict (organization_id) do nothing;
    insert into public.config_aviso_de_agendamento (organization_id, usa_numero_do_aviso_de_caso, ligado)
      values ('${ORG_A}', true, false)
      on conflict (organization_id) do nothing;
  `);
});

describe("9812 — a porta de escrita do modelo", () => {
  it("CONTROLE POSITIVO: o admin grava o modelo da conexão do aviso de caso, e recebe o valor anterior", () => {
    expect(valor(`${comoMembro(ADMIN_A)}\n${definir(ORG_A, MODELO_A)}`)).toBe("<nulo>");
    expect(modeloGravado(ORG_A)).toBe(MODELO_A);
  });

  it("o modelo da conta Meta da conexão (sem conexão gravada) também serve", () => {
    expect(valor(`${comoMembro(ADMIN_A)}\n${definir(ORG_A, MODELO_DA_CONTA)}`)).toBe(MODELO_A);
    expect(modeloGravado(ORG_A)).toBe(MODELO_DA_CONTA);
  });

  it("modelo de OUTRA conexão da mesma organização é recusado, e nada muda", () => {
    expect(erroDe(`${comoMembro(ADMIN_A)}\n${definir(ORG_A, MODELO_DE_OUTRA_CONEXAO)}`)).toMatch(/aviso_de_agendamento_modelo_invalido/);
    expect(modeloGravado(ORG_A)).toBe(MODELO_DA_CONTA);
  });

  it("modelo do VIZINHO é recusado", () => {
    expect(erroDe(`${comoMembro(ADMIN_A)}\n${definir(ORG_A, MODELO_B)}`)).toMatch(/aviso_de_agendamento_modelo_invalido/);
  });

  it("nulo limpa (volta ao modelo do aviso de caso)", () => {
    sql(`${comoMembro(ADMIN_A)}\n${definir(ORG_A, null)}`);
    expect(modeloGravado(ORG_A)).toBe("<nulo>");
  });

  it("o admin do vizinho não grava em A", () => {
    expect(erroDe(`${comoMembro(ADMIN_B)}\n${definir(ORG_A, MODELO_A)}`)).toMatch(/aviso_de_agendamento_forbidden/);
  });

  it("`agent` é recusado", () => {
    expect(erroDe(`${comoMembro(ATENDENTE_A)}\n${definir(ORG_A, MODELO_A)}`)).toMatch(/aviso_de_agendamento_forbidden/);
  });

  it("organização sem configuração salva é recusada, sem criar linha", () => {
    expect(erroDe(`${comoMembro(ADMIN_B)}\n${definir(ORG_B, MODELO_B)}`)).toMatch(/aviso_de_agendamento_sem_config/);
    expect(valor(`select count(*) from public.config_aviso_de_agendamento where organization_id = '${ORG_B}'`)).toBe("0");
  });

  it("a anon key não alcança a função", () => {
    expect(erroDe(`set role anon;\n${definir(ORG_A, MODELO_A)}`)).toMatch(/permission denied/i);
  });
});
