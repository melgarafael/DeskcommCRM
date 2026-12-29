/**
 * 9826 — nota, estado, retorno, demanda e sugestão de dado de um contato seguem quem o atende;
 * a execução de automação é de manager para cima. Tudo lido com os claims da pessoa.
 *
 * Modo `own`: o contato do BRUNO e o da ANA têm cada um a sua conversa. MISTO tem conversa do
 * Bruno e negócio da Ana. PESSOAL foi marcado pelo Bruno.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { countAs, sql } from "./gov-helpers";

const id = (n: number) => `98260000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [ORG, OUTRA] = [id(1), id(2)];
const [ANA, BRUNO, VIEWER, GESTORA, ADMIN, PLATAFORMA, DE_FORA] = [11, 12, 13, 14, 15, 16, 17].map(id) as [
  string, string, string, string, string, string, string,
];
const SESSAO = id(21);
const CONTATO = { bruno: id(31), ana: id(32), misto: id(33), pessoal: id(34), semDono: id(35) };
const CONVERSA = { bruno: id(41), ana: id(42), misto: id(43), pessoal: id(44), semDono: id(45) };
const [FUNIL, ETAPA, REGRA, EXECUCAO, JOB] = [id(51), id(52), id(61), id(62), id(63)];
const DO_CONTATO = ["lead_notes", "lead_state", "cron_jobs", "demandas", "contact_field_proposals"];

const ve = (quem: string, tabela: string, contato: string, mais = "") =>
  countAs(quem, `select count(*) from public.${tabela} where contact_id = '${contato}' ${mais};`);
const modo = (m: string) =>
  sql(`update public.organizations set settings = settings || '{"visibility_mode":"${m}"}' where id = '${ORG}';`);

beforeAll(() => {
  const pessoas = [ANA, BRUNO, VIEWER, GESTORA, ADMIN, PLATAFORMA, DE_FORA];
  const contatos = Object.values(CONTATO);
  const cada = (f: (contato: string) => string) => contatos.map(f).join(", ");
  sql(`
    insert into auth.users (id, email) values ${pessoas.map((p, i) => `('${p}', 'p${i}-9826@invariant.test')`).join(", ")};
    insert into public.organizations (id, slug, legal_name, display_name, settings) values
      ('${ORG}', 'atende-9826', 'Atende', 'Atende', '{"visibility_mode":"own"}'),
      ('${OUTRA}', 'outra-9826', 'Outra', 'Outra', '{}');
    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ('${ANA}', '${ORG}', 'agent', now()), ('${BRUNO}', '${ORG}', 'agent', now()), ('${VIEWER}', '${ORG}', 'viewer', now()),
      ('${GESTORA}', '${ORG}', 'manager', now()), ('${ADMIN}', '${ORG}', 'admin', now()), ('${DE_FORA}', '${OUTRA}', 'manager', now());
    insert into public.platform_admins (user_id, granted_by, scope, mfa_required, reason)
      values ('${PLATAFORMA}', '${PLATAFORMA}', 'full', false, 'invariante 9826');
    insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
      values ('${SESSAO}', '${ORG}', 'atende-9826', '\\x00'::bytea);
    insert into public.contacts (id, organization_id, display_name) values ${cada((c) => `('${c}', '${ORG}', 'Contato')`)};
    insert into public.conversations (id, organization_id, contact_id, channel_session_id, status, assigned_to_user_id, assigned_at) values
      ('${CONVERSA.bruno}', '${ORG}', '${CONTATO.bruno}', '${SESSAO}', 'claimed', '${BRUNO}', now()),
      ('${CONVERSA.ana}', '${ORG}', '${CONTATO.ana}', '${SESSAO}', 'claimed', '${ANA}', now()),
      ('${CONVERSA.misto}', '${ORG}', '${CONTATO.misto}', '${SESSAO}', 'claimed', '${BRUNO}', now()),
      ('${CONVERSA.pessoal}', '${ORG}', '${CONTATO.pessoal}', '${SESSAO}', 'claimed', '${BRUNO}', now()),
      ('${CONVERSA.semDono}', '${ORG}', '${CONTATO.semDono}', '${SESSAO}', 'claimed', '${BRUNO}', now());
    insert into public.crm_pipelines (id, organization_id, name, slug) values ('${FUNIL}', '${ORG}', 'Funil', 'funil-9826');
    insert into public.crm_stages (id, organization_id, pipeline_id, name, slug, position)
      values ('${ETAPA}', '${ORG}', '${FUNIL}', 'Novo', 'novo', 1000);
    insert into public.crm_leads (organization_id, pipeline_id, stage_id, title, contact_id, owner_user_id, owner_kind) values
      ('${ORG}', '${FUNIL}', '${ETAPA}', 'Da Ana', '${CONTATO.misto}', '${ANA}', 'user'),
      ('${ORG}', '${FUNIL}', '${ETAPA}', 'Sem dono', '${CONTATO.semDono}', null, null);

    delete from public.lead_state where organization_id = '${ORG}';
    delete from public.demandas where organization_id = '${ORG}';
    insert into public.lead_notes (organization_id, contact_id, headline, body) values ${cada((c) => `('${ORG}', '${c}', 'nota', 'corpo')`)};
    insert into public.lead_state (organization_id, contact_id, next_action) values ${cada((c) => `('${ORG}', '${c}', 'ligar')`)};
    insert into public.cron_jobs (organization_id, contact_id, kind, next_run_at, payload)
      values ${cada((c) => `('${ORG}', '${c}', 'at', now() + interval '1 day', '{"reason":"retorno"}')`)};
    insert into public.demandas (organization_id, contact_id, assunto) values ${cada((c) => `('${ORG}', '${c}', 'assunto')`)};
    -- E-mail e telefone chegam sem conversation_id: é a forma que o produto grava.
    insert into public.contact_field_proposals (organization_id, contact_id, campo, valor_proposto, trecho, expires_at)
      values ${cada((c) => `('${ORG}', '${c}', 'email', 'a@invariant.test', 'meu e-mail é', now() + interval '1 day')`)};
    update public.contacts set is_personal = true, personal_owner_user_id = '${BRUNO}' where id = '${CONTATO.pessoal}';

    insert into public.automation_rules (id, organization_id, name, trigger_event) values ('${REGRA}', '${ORG}', 'Regra', 'lead.created');
    insert into public.automation_rule_runs (id, organization_id, rule_id, status) values ('${EXECUCAO}', '${ORG}', '${REGRA}', 'success');
    insert into public.job_queue (id, organization_id, contact_id, kind) values ('${JOB}', '${ORG}', '${CONTATO.ana}', 'followup_turn');
    insert into public.lead_state_transitions (organization_id, contact_id, from_stage, to_stage) values ('${ORG}', '${CONTATO.ana}', 'new', 'contacted');
    insert into public.before_send_traces (organization_id, job_id, contact_id, channel_session_id, trace)
      values ('${ORG}', '${JOB}', '${CONTATO.ana}', '${SESSAO}', '[]');
  `);
});

describe.each(DO_CONTATO)("%s", (tabela) => {
  it("segue a conversa do contato", () => {
    expect([ANA, BRUNO, VIEWER, GESTORA].map((q) => ve(q, tabela, CONTATO.bruno))).toEqual([0, 1, 1, 1]);
    expect([ANA, BRUNO, VIEWER, GESTORA].map((q) => ve(q, tabela, CONTATO.ana))).toEqual([1, 0, 1, 1]);
    expect(ve(DE_FORA, tabela, CONTATO.bruno)).toBe(0);
  });

  it.each(["own", "own_and_unassigned", "own_and_sector", "all"])("contato pessoal é só de quem o marcou — modo %s", (m) => {
    modo(m);
    try {
      expect([ANA, BRUNO, VIEWER, GESTORA].map((q) => ve(q, tabela, CONTATO.pessoal))).toEqual([0, 1, 0, 0]);
    } finally {
      modo("own");
    }
  });
});

describe("quem enxerga o negócio e não a conversa", () => {
  it.each([["lead_state", 1], ["cron_jobs", 1], ["demandas", 1], ["lead_notes", 0], ["contact_field_proposals", 0]] as const)(
    "%s: %i",
    (tabela, esperado) => {
      expect(countAs(ANA, `select count(*) from public.crm_leads where contact_id = '${CONTATO.misto}';`)).toBe(1);
      expect(countAs(ANA, `select count(*) from public.conversations where contact_id = '${CONTATO.misto}';`)).toBe(0);
      expect(ve(ANA, tabela, CONTATO.misto)).toBe(esperado);
    },
  );

  // Régua do produto: em `own_and_unassigned`, o negócio sem dono é de todo atendente.
  it("negócio sem dono dá o estado, o retorno e a demanda; a nota e a sugestão seguem a conversa", () => {
    modo("own_and_unassigned");
    try {
      expect(DO_CONTATO.map((t) => ve(ANA, t, CONTATO.semDono))).toEqual([0, 1, 1, 1, 0]);
    } finally {
      modo("own");
    }
  });
});

it("a sugestão nascida numa conversa segue essa conversa, e não outra do contato", () => {
  sql(`
    insert into public.contact_field_proposals (organization_id, contact_id, conversation_id, campo, valor_proposto, expires_at)
      values ('${ORG}', '${CONTATO.ana}', '${CONVERSA.bruno}', 'name', 'Nome', now() + interval '1 day');`);
  const nome = "and campo = 'name'";
  expect([ANA, BRUNO, GESTORA].map((q) => ve(q, "contact_field_proposals", CONTATO.ana, nome))).toEqual([0, 1, 1]);
});

it("automation_rule_runs é de manager para cima, na própria organização", () => {
  const contar = `select count(*) from public.automation_rule_runs where id = '${EXECUCAO}';`;
  expect([VIEWER, ANA, GESTORA, ADMIN, PLATAFORMA, DE_FORA].map((q) => countAs(q, contar))).toEqual([0, 0, 1, 1, 1, 0]);
});

it("as consultas das telas passam com as colunas liberadas", () => {
  const passa = (quem: string, consulta: string) => countAs(quem, `select count(*) from (${consulta}) x;`);
  expect(passa(ANA, `select status from public.job_queue where id = '${JOB}' and organization_id = '${ORG}'`)).toBe(1);
  expect(passa(ANA, `select contact_id, next_action, next_action_seq, updated_at from public.lead_state where organization_id = '${ORG}' and contact_id = '${CONTATO.ana}'`)).toBe(1);
  expect(passa(GESTORA, `select created_at, to_stage from public.lead_state_transitions where organization_id = '${ORG}'`)).toBe(1);
  expect(passa(GESTORA, `select vetoed_gate, vetoed_code, tipo_envio, created_at from public.before_send_traces where organization_id = '${ORG}' and contact_id = '${CONTATO.ana}'`)).toBe(1);
  for (const [tabela, coluna] of [["job_queue", "payload"], ["lead_state", "qualification"], ["lead_state_transitions", "reason"], ["before_send_traces", "trace"], ["outbound_copies", "id"]]) {
    expect(() => countAs(ADMIN, `select count(${coluna}) from public.${tabela};`)).toThrow(/permission denied/);
  }
});
